import DOMPurify from "dompurify";
import type { MediaFiles } from "../../model/chat";
import type { ProcessedMessage } from "../../types/messages";
import type { Message, TranslationContent } from "./types";
import { extractMediaId } from "./mediaUtils";
import { parseSkypeEmoji } from "./skypeEmoji";
import { cleanDisplayName } from "./displayName";
import { decodeXmlEntities } from "../../utils/xmlEntities";
import { htmlToText } from "../../utils/plainText";
import { debugLog } from "../../utils/debug";
import { extractQuote, type SkypeQuote } from "./quote";
import { skypeConversationKind } from "./kind";
import {
  CONTENT_PATTERNS,
  PURIFY_CONFIG,
  THREAD_ACTIVITY_PATTERNS,
  CALL_EVENT_PATTERNS,
  STRIP_HTML_PATTERN,
  STRIP_SKYPE_PATTERN,
  PREVIEW_MAX_LENGTH,
} from "./constants";

interface MessageProcessorContext {
  userId: string;
  swapRoles: boolean;
  mediaFiles?: MediaFiles;
  skipIds: Set<string>;
  /** Every message of the conversation by ID, so a quote only points at one that is there. */
  messagesById: Map<string, Message>;
  /** The name each person goes by in this conversation (see conversationNames). */
  names: Map<string, string>;
}

/** How a person is looked up by ID: without the type prefix, whatever the letter case. */
const nameKey = (id: string) => (cleanDisplayName(id) ?? id).toLowerCase();

const namesCache = new WeakMap<Message[], Map<string, string>>();

/** Something a person wrote or sent, whose display name is the one shown above it. */
const isWrittenMessage = (messagetype: string) =>
  messagetype === "Text" || messagetype.startsWith("RichText");

/**
 * The name each person goes by in a conversation: the display name on the messages they
 * wrote or sent (their newest one that has a name). A call record carries names of its
 * own, which can differ (a profile name, or an older one), so call lines use these
 * instead and the same person has one name throughout the conversation. Calls, notices
 * and other events are not asked: the name on one of those is not shown above anything,
 * and may be the very name this is here to replace. Worked out once per conversation.
 */
export function conversationNames(messages: Message[]): Map<string, string> {
  const cached = namesCache.get(messages);
  if (cached) return cached;
  const names = new Map<string, string>();
  for (const message of messages) {
    if (!message.from || !message.displayName) continue;
    if (!isWrittenMessage(message.messagetype ?? "")) continue;
    const key = nameKey(message.from);
    if (names.has(key)) continue;
    const name = cleanDisplayName(message.displayName)?.trim();
    if (name) names.set(key, name);
  }
  namesCache.set(messages, names);
  return names;
}

const escapeText = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function createBaseMessage(
  message: Message,
  context: MessageProcessorContext,
  content: string,
  type: ProcessedMessage["type"],
): ProcessedMessage {
  const { userId, swapRoles } = context;
  const isOwner = swapRoles ? message.from !== userId : message.from === userId;

  return {
    id: message.id,
    displayName: cleanDisplayName(message.displayName),
    timestamp: message.originalarrivaltime,
    content,
    type,
    from: message.from,
    isOwner,
    originalMessageType: message.messagetype,
  };
}

/** A Skype ID without its type prefix ("8:live:x" and "live:x" are the same account). */
const bareId = (id: string) => id.replace(/^\d+:/, "");
/** How far a quote's time may be from the quoted message's own and still be that message. */
const QUOTE_TIME_TOLERANCE_MS = 5 * 60 * 1000;

/**
 * The ID of the message a quote quotes, when it is safely a message of this conversation:
 * a message with that ID is here, the quote doesn't name another conversation, and the
 * quote's time is that message's. An ID alone isn't enough, since a quote can be of a
 * message elsewhere whose ID happens to be used here too; a quote that gives neither a
 * conversation nor a time can't be checked, and points nowhere.
 */
function quotedMessageId(
  quote: SkypeQuote,
  message: Message,
  context: MessageProcessorContext,
): string | undefined {
  const target = quote.messageId ? context.messagesById.get(quote.messageId) : undefined;
  if (!target || (!quote.conversationId && !quote.timestamp)) return undefined;

  if (quote.conversationId) {
    // In a chat between two people each side names the conversation after the other
    // person, so a quote written by either of them names this conversation or its owner.
    // A group has one ID for everyone: there the owner's ID is some other conversation
    const named = bareId(quote.conversationId);
    const here = [message.conversationid];
    if (skypeConversationKind(message.conversationid) === "direct") here.push(context.userId);
    if (!here.map(bareId).includes(named)) return undefined;
  }
  if (quote.timestamp) {
    const apart = Math.abs(
      new Date(quote.timestamp).getTime() - new Date(target.originalarrivaltime).getTime(),
    );
    if (!(apart <= QUOTE_TIME_TOLERANCE_MS)) return undefined;
  }
  return target.id;
}

/** The quote as the viewer keeps it on a message. */
function shownQuote(
  quote: SkypeQuote,
  message: Message,
  context: MessageProcessorContext,
): NonNullable<ProcessedMessage["quote"]> {
  const shown: NonNullable<ProcessedMessage["quote"]> = { text: quote.text };
  const author = cleanDisplayName(quote.author ?? null);
  if (author) shown.author = author;
  if (quote.timestamp) shown.timestamp = quote.timestamp;
  const messageId = quotedMessageId(quote, message, context);
  if (messageId) shown.messageId = messageId;
  return shown;
}

/**
 * Builds a message from its own content: the message it replies to (Skype's <quote> at
 * the start) is taken out first and kept as the quote, so that what the message is and
 * which photo or file it carries are decided by its own content, never by what it quotes.
 */
function withQuote(
  message: Message,
  context: MessageProcessorContext,
  build: (own: Message) => ProcessedMessage,
): ProcessedMessage {
  const { quote, rest } = extractQuote(message.content);
  const processed = build(rest === message.content ? message : { ...message, content: rest });
  if (quote) processed.quote = shownQuote(quote, message, context);
  return processed;
}

/** A text message from its content (Skype markup). */
function createTextMessage(message: Message, context: MessageProcessorContext): ProcessedMessage {
  return withQuote(message, context, (own) =>
    createBaseMessage(own, context, parseMessageContent(own.content), "text"),
  );
}

/** A RichText message: text, or a Teams media message (img/video tags with media URLs). */
function createRichTextMessage(message: Message, context: MessageProcessorContext): ProcessedMessage {
  return withQuote(message, context, (own) =>
    extractMediaId(own.content)
      ? handleMediaMessage(own, context)
      : createBaseMessage(own, context, parseMessageContent(own.content), "text"),
  );
}

/**
 * Extracts the translated text from a Translation message's JSON content.
 * Translation messages contain metadata about translations in JSON format.
 */
function parseTranslationContent(content: string): string | null {
  try {
    const translationData: TranslationContent = JSON.parse(content);
    return translationData.translations[0]?.translation || null;
  } catch (error) {
    console.error("[messageProcessor] Failed to parse translation content:", {
      error,
      contentLength: content.length,
    });
    return null;
  }
}

/**
 * Handles Translation message types.
 * 
 * Translation logic:
 * - When the owner sends a message: Translation message contains metadata, followed by RichText with original.
 *   We show the original (RichText) and skip the Translation metadata message.
 * - When others send messages: Translation message contains the translated text for the owner.
 *   We show the translated text and skip the following RichText (which contains original in sender's language).
 * 
 * This reflects the natural conversation flow where the owner sees messages in their language.
 */
function handleTranslation(
  message: Message,
  nextMessage: Message | undefined,
  context: MessageProcessorContext,
): ProcessedMessage | null {
  const { userId, skipIds } = context;
  const isFromUserId = message.from === userId;

  // Owner's messages: show original (next RichText), skip Translation metadata
  if (isFromUserId && nextMessage?.messagetype === "RichText") {
    skipIds.add(nextMessage.id);
    const processed = createTextMessage({ ...nextMessage, from: message.from }, context);
    // Keep the Translation message traceable: links to it resolve to this bubble
    processed.mergedIds = [message.id];
    return processed;
  }

  // Others' messages: extract translated text from Translation message's JSON content
  const translatedText = parseTranslationContent(message.content);
  const content = translatedText || message.content;

  const processed = createTextMessage({ ...message, content }, context);

  // Skip the following RichText message (contains original in sender's language),
  // but keep it traceable: links to it resolve to this bubble
  if (nextMessage?.messagetype === "RichText") {
    skipIds.add(nextMessage.id);
    processed.mergedIds = [nextMessage.id];
  }

  return processed;
}

function handleMediaMessage(
  message: Message,
  context: MessageProcessorContext,
): ProcessedMessage {
  const { mediaFiles } = context;
  const mediaId = extractMediaId(message.content);
  const hasMedia = Boolean(mediaId && mediaFiles);

  // If media files are not available, parse and display filename/size like generic files.
  // Where there is no DOM (the server, reading messages for its search index) the file is
  // never shown, so its name, when the message gives one, is what the message says
  const named = /<OriginalName v="/.test(message.content);
  const content =
    hasMedia && (DOMPurify.isSupported || !named)
      ? parseMessageContent(message.content)
      : parseMediaFileInfo(message.content);

  const processedMessage = createBaseMessage(
    message,
    context,
    content,
    hasMedia ? "media" : "text",
  );

  if (hasMedia && mediaId) {
    processedMessage.mediaUrl = mediaId;
  }

  return processedMessage;
}

/**
 * Formats file size in bytes to human-readable format (KB or MB).
 */
function formatFileSize(fileSizeBytes: number): string {
  const fileSizeKB = fileSizeBytes / 1024;
  const fileSizeMB = fileSizeKB / 1024;

  if (fileSizeMB >= 1) {
    return `${fileSizeMB.toFixed(1)} MB`;
  }
  return `${fileSizeKB.toFixed(1)} KB`;
}

/**
 * Parses filename and file size from RichText/Media_GenericFile content.
 * These files are not available in the export, so we only display the metadata.
 */
function parseGenericFile(content: string): string {
  const originalNameMatch = content.match(/<OriginalName v="([^"]+)"(?:\s*\/>|><\/OriginalName>)/);
  const fileSizeMatch = content.match(/<FileSize v="(\d+)"(?:\s*\/>|><\/FileSize>)/);

  const filename = originalNameMatch?.[1] || "Unknown file";
  const fileSizeBytes = fileSizeMatch ? parseInt(fileSizeMatch[1], 10) : null;

  if (fileSizeBytes !== null && !Number.isNaN(fileSizeBytes)) {
    return `📎 <em>${filename}</em> (${formatFileSize(fileSizeBytes)})`;
  }

  return `📎 <em>${filename}</em>`;
}

/**
 * Parses media file info (video/image) from URIObject content when media files are not available.
 * Determines if it's a video or image based on the type attribute or filename extension.
 */
function parseMediaFileInfo(content: string): string {
  const originalNameMatch = content.match(/<OriginalName v="([^"]+)"(?:\s*\/>|><\/OriginalName>)/);
  const fileSizeMatch = content.match(/<FileSize v="(\d+)"(?:\s*\/>|><\/FileSize>)/);
  const typeMatch = content.match(/<URIObject[^>]*type="([^"]+)"/);

  const filename = originalNameMatch?.[1] || "Unknown file";
  const fileSizeBytes = fileSizeMatch ? parseInt(fileSizeMatch[1], 10) : null;
  const type = typeMatch?.[1]?.toLowerCase() || "";

  // Determine if it's a video or image based on type attribute or filename extension
  const isVideo =
    type.startsWith("video") ||
    /\.(mp4|avi|mov|wmv|flv|webm|mkv|m4v)$/i.test(filename);
  const icon = isVideo ? "📹" : "📷";

  if (fileSizeBytes !== null && !Number.isNaN(fileSizeBytes)) {
    return `${icon} <em>${filename}</em> (${formatFileSize(fileSizeBytes)})`;
  }

  return `${icon} <em>${filename}</em>`;
}

function handleSystemMessage(
  message: Message,
  context: MessageProcessorContext,
  content: string,
  type: ProcessedMessage["type"],
): ProcessedMessage {
  const processedMessage = createBaseMessage(message, context, content, type);
  processedMessage.displayName = null;
  processedMessage.isOwner = false;
  return processedMessage;
}

function processMessage(
  message: Message,
  nextMessage: Message | undefined,
  context: MessageProcessorContext,
): ProcessedMessage | null {
  const { skipIds } = context;
  const { messagetype } = message;

  // Skip messages that were already processed as part of a Translation pair
  // (e.g., RichText messages that follow Translation messages)
  if (skipIds.has(message.id)) {
    return null;
  }

  // Skip RichText/Media_Album messages (they are just images stacked together)
  if (messagetype === "RichText/Media_Album") {
    return null;
  }

  // Translation messages require special handling with lookahead to next message
  if (messagetype === "Translation") {
    return handleTranslation(message, nextMessage, context);
  }

  if (
    messagetype === "RichText/UriObject" ||
    messagetype === "RichText/Media_Video"
  ) {
    return withQuote(message, context, (own) => handleMediaMessage(own, context));
  }

  if (messagetype === "RichText/Media_GenericFile") {
    return withQuote(message, context, (own) =>
      createBaseMessage(own, context, parseGenericFile(own.content), "text"),
    );
  }

  if (messagetype === "RichText" || messagetype === "RichText/Html") {
    return createRichTextMessage(message, context);
  }

  if (messagetype.startsWith("ThreadActivity")) {
    const systemContent = parseThreadActivity(message);
    return systemContent
      ? handleSystemMessage(message, context, systemContent, "system")
      : null;
  }

  if (messagetype.startsWith("Event/Call")) {
    return createBaseMessage(
      message,
      context,
      parseCallEvent(message, context),
      "call",
    );
  }

  if (messagetype === "Notice") {
    return handleSystemMessage(
      message,
      context,
      parseNotice(message),
      "notice",
    );
  }

  if (messagetype === "PopCard") {
    return handleSystemMessage(
      message,
      context,
      parsePopCard(message),
      "notice",
    );
  }

  if (messagetype.startsWith("InviteFreeRelationshipChanged")) {
    return handleSystemMessage(
      message,
      context,
      parseMessageContent(message.content),
      "system",
    );
  }

  if (messagetype === "Text") {
    return createBaseMessage(message, context, message.content, "text");
  }

  debugLog("[messageProcessor] Processing unknown message type as text:", {
    messageId: message.id,
    messagetype,
    conversationId: message.conversationid,
    from: message.from,
    displayName: message.displayName,
    timestamp: message.originalarrivaltime,
    version: message.version,
    contentLength: message.content.length,
    contentPreview: message.content.substring(0, 100),
    hasProperties: !!message.properties,
  });

  return createBaseMessage(
    message,
    context,
    parseMessageContent(message.content),
    "text",
  );
}

/**
 * Processes raw Skype messages into a format suitable for display.
 * Handles message types, translations, media, and system messages.
 * @param messages - Raw messages from Skype export
 * @param userId - The user's ID for determining message ownership
 * @param swapRoles - If true, swap the perspective (show conversation from other participant's view)
 * @param mediaFiles - Optional map of media files for media message handling
 * @param maxMessages - Optional limit on number of messages to process
 */
export function processMessages(
  messages: Message[],
  userId: string,
  swapRoles = false,
  mediaFiles?: MediaFiles,
  maxMessages?: number,
): ProcessedMessage[] {
  const startTime = performance.now();
  const context: MessageProcessorContext = {
    userId,
    swapRoles,
    mediaFiles,
    skipIds: new Set<string>(),
    messagesById: new Map(messages.map((message) => [message.id, message])),
    names: conversationNames(messages),
  };

  const endIndex = maxMessages
    ? Math.min(maxMessages, messages.length)
    : messages.length;
  const processedMessages: ProcessedMessage[] = [];

  debugLog("[messageProcessor] Starting message processing:", {
    totalMessages: messages.length,
    maxMessages,
    endIndex,
    userId,
    swapRoles,
    hasMediaFiles: !!mediaFiles,
  });

  for (let i = 0; i < endIndex; i++) {
    const message = messages[i];
    if (context.skipIds.has(message.id)) continue;

    const nextMessage = messages[i + 1];
    const processed = processMessage(message, nextMessage, context);

    if (processed) {
      processedMessages.push(processed);
    }
  }

  const duration = performance.now() - startTime;
  debugLog("[messageProcessor] Message processing complete:", {
    inputCount: endIndex,
    outputCount: processedMessages.length,
    skippedCount: context.skipIds.size,
    duration: `${duration.toFixed(2)}ms`,
  });

  return processedMessages;
}

/**
 * Parses and sanitizes message content, converting Skype-specific markup to HTML.
 * Handles emoji, links, formatting, and removes unwanted tags.
 */
function parseMessageContent(content: string): string {
  if (!content) return "";

  let parsed = parseSkypeEmoji(content);

  for (const [pattern, replacement] of CONTENT_PATTERNS) {
    parsed = parsed.replace(pattern, replacement);
  }

  // Where there is no DOM (the server, reading messages for its search index) nothing can
  // be sanitized, so nothing but the text is given, escaped: never the HTML as it came
  if (!DOMPurify.isSupported) return escapeText(htmlToText(parsed).text);

  return DOMPurify.sanitize(parsed, PURIFY_CONFIG);
}

function parseThreadActivity(message: Message): string | null {
  const { messagetype, content } = message;

  if (messagetype === "ThreadActivity/AddMember") {
    const targetMatches = content.match(THREAD_ACTIVITY_PATTERNS.AddMember);
    if (!targetMatches) return null;

    const members = targetMatches
      .map(
        (target) =>
          target
            .replace(/<\/?target>/g, "")
            .split(":")
            .pop() || "",
      )
      .filter(Boolean)
      .join(", ");

    return members ? `Added ${members} to the conversation` : null;
  }

  const valueMatch = content.match(THREAD_ACTIVITY_PATTERNS.Value);
  if (!valueMatch) return null;

  const value = valueMatch[1].toLowerCase() === "true";

  if (messagetype === "ThreadActivity/HistoryDisclosedUpdate") {
    return value ? "Chat history is now visible" : "Chat history is now hidden";
  }

  if (messagetype === "ThreadActivity/JoiningEnabledUpdate") {
    return value
      ? "Anyone can join this conversation"
      : "Joining this conversation is restricted";
  }

  return null;
}

interface CallParticipant {
  identity: string;
  name: string;
}

/**
 * A call participant as the call line names them: by the name they go by in the
 * conversation, when it differs from the one in the call record, with the record's own
 * name kept in a tooltip (in HTML; `plain` gives the name alone, as text).
 */
function callParticipantLabel(
  participant: CallParticipant,
  names: Map<string, string>,
  plain: boolean,
): string {
  const recorded = participant.name;
  const shown = names.get(nameKey(participant.identity));
  if (!shown || shown === recorded) return plain ? recorded : escapeText(recorded);
  if (plain) return shown;
  return `<abbr title="Name in the call record: ${escapeText(recorded)}">${escapeText(shown)}</abbr>`;
}

function formatCallDuration(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  const remainingSeconds = Math.floor(seconds % 60);

  return minutes > 0
    ? `${minutes}m ${remainingSeconds}s`
    : `${remainingSeconds}s`;
}

function normaliseParticipantName(
  name: string | null,
  identity: string,
): string {
  const trimmedName = name ? name.trim() : "";

  return (
    cleanDisplayName(trimmedName) ||
    cleanDisplayName(identity) ||
    trimmedName ||
    identity ||
    "Unknown participant"
  );
}

function extractCallDetails(content: string): {
  participants: CallParticipant[];
  maxDuration: number | null;
} {
  const participantData: CallParticipant[] = [];
  const seenIdentities = new Set<string>();
  let maxDuration = 0;

  let partMatch: RegExpExecArray | null;
  while ((partMatch = CALL_EVENT_PATTERNS.Part.exec(content)) !== null) {
    const identity = partMatch[1] ?? "";
    const partBody = partMatch[2] ?? "";
    const identityKey = identity.toLowerCase();

    if (!seenIdentities.has(identityKey)) {
      seenIdentities.add(identityKey);
      const nameMatch = partBody.match(CALL_EVENT_PATTERNS.Name);
      // As text: the record is XML, so "&amp;" in it is an ampersand in the name
      const name = decodeXmlEntities(nameMatch?.[1] ?? "");
      participantData.push({
        identity,
        name: normaliseParticipantName(name, identity),
      });
    }

    const durationMatch = partBody.match(CALL_EVENT_PATTERNS.Duration);
    if (durationMatch) {
      const seconds = parseFloat(durationMatch[1]);
      if (!Number.isNaN(seconds)) {
        maxDuration = Math.max(maxDuration, seconds);
      }
    }
  }

  return {
    participants: participantData,
    maxDuration: maxDuration > 0 ? maxDuration : null,
  };
}

/**
 * Parses call event messages and formats them with participant names.
 * Handles role swapping: when viewing from another participant's perspective,
 * "You" refers to that participant, not the original user.
 */
function parseCallEvent(
  message: Message,
  context: MessageProcessorContext,
  { plain = false }: { plain?: boolean } = {},
): string {
  const typeMatch = message.content.match(CALL_EVENT_PATTERNS.Type);
  const rawType = typeMatch?.[1]?.toLowerCase();
  const { participants: participantData, maxDuration } = extractCallDetails(
    message.content,
  );
  const { userId, swapRoles } = context;
  const userIdLower = userId.toLowerCase();
  const userCleanLower =
    cleanDisplayName(userId)?.toLowerCase() ?? userIdLower;

  // Normalise participant identities for comparison (handle both raw IDs and display names)
  const participants = participantData.map((participant) => ({
    identityLower: participant.identity.toLowerCase(),
    cleanIdentityLower:
      cleanDisplayName(participant.identity)?.toLowerCase() ??
      participant.identity.toLowerCase(),
    label: callParticipantLabel(participant, context.names, plain),
  }));

  // Determine viewer identity: if role-swapped, use the other participant's identity
  let viewerIdentityLower = userIdLower;
  let viewerCleanLower = userCleanLower;

  if (swapRoles) {
    const otherParticipant = participants.find(
      (participant) =>
        participant.identityLower !== userIdLower &&
        participant.cleanIdentityLower !== userCleanLower,
    );

    if (otherParticipant) {
      viewerIdentityLower = otherParticipant.identityLower;
      viewerCleanLower = otherParticipant.cleanIdentityLower;
    }
  }

  // Map participants to labels, replacing viewer with "You"
  const participantLabels = participants.map((participant) => {
    const isViewer =
      participant.identityLower === viewerIdentityLower ||
      participant.cleanIdentityLower === viewerCleanLower;

    if (isViewer) {
      return "You";
    }

    // When role-swapped, show the original user's name (not "You")
    if (swapRoles) {
      if (
        participant.identityLower === userIdLower ||
        participant.cleanIdentityLower === userCleanLower
      ) {
        return participant.label;
      }
    }

    return participant.label;
  });

  const participantsText =
    participantLabels.length > 0 ? participantLabels.join(", ") : "";
  const durationText =
    typeof maxDuration === "number"
      ? formatCallDuration(maxDuration)
      : null;

  if (!rawType) {
    return participantsText
      ? `Call event • ${participantsText}`
      : "Call event";
  }

  if (rawType === "started") {
    return participantsText
      ? `Call started • ${participantsText}`
      : "Call started";
  }

  if (rawType === "missed") {
    return participantsText
      ? `Missed call • ${participantsText}`
      : "Missed call";
  }

  if (rawType === "ended") {
    if (durationText && participantsText) {
      return `Call ended • ${durationText} • ${participantsText}`;
    }
    if (durationText) {
      return `Call ended • ${durationText}`;
    }
    return participantsText
      ? `Call ended • ${participantsText}`
      : "Call ended";
  }

  return participantsText
    ? `Call ${rawType} • ${participantsText}`
    : `Call ${rawType}`;
}

interface NoticeAttachment {
  title?: string;
  text?: string;
}

interface NoticeData {
  attachments?: Array<{ content?: NoticeAttachment }>;
}

function parseNotice(message: Message): string {
  try {
    const data = JSON.parse(message.content) as NoticeData[];
    const attachment = data[0]?.attachments?.[0]?.content;
    return attachment?.title || attachment?.text || "System Notice";
  } catch (error) {
    console.error("[messageProcessor] Failed to parse notice:", {
      error,
      messageId: message.id,
      messageType: message.messagetype,
    });
    return "System Notice";
  }
}

interface PopCardContent {
  title?: string;
  text?: string;
}

interface PopCardData {
  content?: PopCardContent;
}

function parsePopCard(message: Message): string {
  try {
    const data = JSON.parse(message.content) as PopCardData[];
    const content = data[0]?.content;
    if (!content) return "System Message";

    const { title, text } = content;
    if (title && text) return `${title}: ${text}`;
    return title || text || "System Message";
  } catch (error) {
    console.error("[messageProcessor] Failed to parse pop card:", {
      error,
      messageId: message.id,
      messageType: message.messagetype,
    });
    return "System Message";
  }
}

function stripHtml(html: string): string {
  if (!html) return "";

  const tempDiv =
    typeof document !== "undefined" ? document.createElement("div") : null;
  if (!tempDiv) {
    return html.replace(STRIP_HTML_PATTERN, "");
  }

  const content = parseSkypeEmoji(html)
    .replace(STRIP_SKYPE_PATTERN, "$1")
    .replace(STRIP_HTML_PATTERN, "");

  tempDiv.innerHTML = content;
  return tempDiv.textContent || tempDiv.innerText || "";
}

function getPreviewText(text: string): string {
  // A reply is previewed by what it says, not by what it quotes
  return stripHtml(extractQuote(text).rest).substring(0, PREVIEW_MAX_LENGTH);
}

/**
 * Generates a preview text for a message, used in conversation list.
 * Handles different message types and extracts appropriate preview content.
 */
export function getMessagePreview(
  message: Message,
  userId: string,
  nextMessage?: Message,
  /** The conversation's names (see conversationNames), for the people in a call. */
  names?: Map<string, string>,
): string {
  const { messagetype, content, from } = message;

  if (messagetype === "Translation") {
    if (from === userId && nextMessage?.messagetype === "RichText") {
      return getPreviewText(nextMessage.content);
    }

    try {
      const translatedText = parseTranslationContent(content);
      return getPreviewText(translatedText || content);
    } catch (error) {
      console.error(
        "[messageProcessor] Failed to get message preview for Translation:",
        {
          error,
          messageId: message.id,
          contentLength: content.length,
        },
      );
      return getPreviewText(content);
    }
  }

  if (
    messagetype === "RichText" ||
    messagetype.startsWith("InviteFreeRelationshipChanged")
  ) {
    return getPreviewText(content);
  }

  if (messagetype === "RichText/Media_GenericFile") {
    // The file this message carries, not one it quotes
    return parseGenericFile(extractQuote(content).rest);
  }

  if (
    messagetype === "RichText/UriObject" ||
    messagetype === "RichText/Media_Video"
  ) {
    const own = extractQuote(content).rest;
    // Check if content has OriginalName tag (media file info available)
    if (own.includes("<OriginalName")) {
      return parseMediaFileInfo(own);
    }
    // Fallback to preview text for other URIObject formats
    return getPreviewText(content);
  }

  if (messagetype.startsWith("ThreadActivity")) {
    try {
      return parseThreadActivity(message) || "System message";
    } catch (error) {
      console.error(
        "[messageProcessor] Failed to parse ThreadActivity for preview:",
        {
          error,
          messageId: message.id,
          messagetype,
        },
      );
      return "System message";
    }
  }

  if (messagetype.startsWith("Event/Call")) {
    try {
      const previewContext: MessageProcessorContext = {
        userId,
        swapRoles: false,
        skipIds: new Set(),
        messagesById: new Map(),
        names: names ?? new Map(),
      };
      // The preview is shown as text: the names, without the tooltip markup
      return parseCallEvent(message, previewContext, { plain: true });
    } catch (error) {
      console.error(
        "[messageProcessor] Failed to parse Call event for preview:",
        {
          error,
          messageId: message.id,
        },
      );
      return "Call event";
    }
  }

  if (messagetype === "Notice") {
    try {
      return parseNotice(message);
    } catch (error) {
      console.error("[messageProcessor] Failed to parse Notice for preview:", {
        error,
        messageId: message.id,
      });
      return "System Notice";
    }
  }

  if (messagetype === "PopCard") {
    try {
      return parsePopCard(message);
    } catch (error) {
      console.error("[messageProcessor] Failed to parse PopCard for preview:", {
        error,
        messageId: message.id,
      });
      return "System Message";
    }
  }

  return "Message";
}

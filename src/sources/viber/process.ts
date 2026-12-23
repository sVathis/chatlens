import type { MediaFiles } from "../../model/chat";
import type { ProcessedMessage } from "../../types/messages";
import type { ProcessOptions } from "../types";
import { findViberEditFolds } from "./edits";
import { mediaKey } from "./load";
import { baseName, hasMedia } from "./media";
import type { ViberMsg } from "./types";
import { escapeHtml, formatDuration, isoTime, oneLine, plainViberText, textToHtml } from "./text";

const PREVIEW_MAX_LENGTH = 100;

/** What a message kind is called when its file or text isn't there. */
const KIND_LABEL: Record<string, string> = {
  image: "\u{1F4F7} Photo",
  video: "\u{1F3A5} Video",
  voice: "\u{1F3A4} Voice message",
  file: "\u{1F4CE} File",
  sticker: "Sticker",
  location: "\u{1F4CD} Location",
  contact: "\u{1F464} Contact",
  call: "\u{1F4DE} Call",
};

const isNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

/**
 * What ViberPC-Export writes as the text of a message whose type it doesn't know and
 * that has no text of its own: a call answered on another device is one, and so are
 * other notices of Viber's. It says nothing, so it is never shown as it is.
 */
const NO_TEXT = "[system message]";
const UNREAD_NOTICE = "Call or notice";

/**
 * Whether the other party rang, when the export says who did. The side a call is shown on
 * (`outgoing`) doesn't say: Viber puts an incoming call answered on another device on the
 * owner's side.
 */
function callDirection(message: ViberMsg): "incoming" | "outgoing" | undefined {
  const incoming = message.call?.incoming;
  return typeof incoming === "boolean" ? (incoming ? "incoming" : "outgoing") : undefined;
}

/**
 * A call in Viber's words ("Answered on another device", "Missed call", "Incoming video
 * call"), as plain text. An export that says nothing about the call names who it was with.
 */
function callLabel(message: ViberMsg): string {
  const call = message.call;
  const direction = callDirection(message);
  const video = call?.video === true ? "video " : "";
  let label: string;
  if (call?.answeredElsewhere === true) label = "Answered on another device";
  else if (call?.missed === true) label = direction === "outgoing" ? "No answer" : `Missed ${video}call`;
  else if (direction) label = `${direction === "incoming" ? "Incoming" : "Outgoing"} ${video}call`;
  else {
    const kind = video ? "Video call" : "Call";
    label = message.peerName ? `${kind} with ${message.peerName}` : kind;
  }
  return label;
}

/** How long a call lasted. A missed call has no length, whatever the export gives for it. */
function callLength(message: ViberMsg): string {
  const call = message.call;
  return call?.durationMs && call.missed !== true ? formatDuration(call.durationMs) : "";
}

/** Viber writes the length after the call, in brackets: "Incoming video call (0:29)". */
const withLength = (label: string, length: string, gap = " ") => (length ? `${label}${gap}(${length})` : label);

/**
 * A call as content. Viber's words for a call don't name the other party, who is then in
 * a tooltip, so a call can still be found by who it was with.
 */
function callHtml(message: ViberMsg): string {
  const label = callLabel(message);
  const named = !message.peerName || label.includes(message.peerName);
  const shown = named
    ? escapeHtml(label)
    : `<abbr title="Call with: ${escapeHtml(message.peerName ?? "")}">${escapeHtml(label)}</abbr>`;
  // Viber leaves a wider gap before the length than one space
  return withLength(shown, callLength(message), "\u00a0 ");
}

/** The content (HTML) of a message that has nothing to show but a note that it is missing. */
function missingNote(message: ViberMsg, label: string): string {
  const named = message.media?.name ? ` ${escapeHtml(message.media.name)}` : "";
  const length = formatDuration(message.media?.durationMs);
  return `<em>${label}${named}${length ? ` (${length})` : ""} — not in this export</em>`;
}

function processMessage(
  message: ViberMsg,
  ownerId: string,
  swapped: boolean,
  mediaFiles: MediaFiles | undefined,
): ProcessedMessage {
  const isOwner = swapped ? message.from !== ownerId : message.from === ownerId;
  const shown: ProcessedMessage = {
    id: message.id,
    displayName: message.authorName,
    timestamp: isoTime(message.timestamp),
    content: "",
    type: "text",
    from: message.from,
    isOwner,
    originalMessageType: message.kind,
  };

  const { replyTo } = message;
  if (replyTo && (replyTo.text || replyTo.messageId)) {
    shown.quote = { text: plainViberText(replyTo.text ?? "") };
    if (replyTo.messageId) shown.quote.messageId = replyTo.messageId;
    if (replyTo.author) shown.quote.author = replyTo.author;
  }
  if (message.edited) shown.edited = true;
  if (message.forwarded) shown.forwarded = true;
  if (message.caption) shown.caption = textToHtml(message.caption);

  const path = message.media?.path;
  const present = hasMedia(path, mediaFiles);

  switch (message.kind) {
    case "call":
      shown.type = "call";
      shown.content = callHtml(message);
      delete shown.quote;
      if (message.call) {
        const direction = callDirection(message);
        const sided = typeof message.call.outgoing === "boolean";
        // Red only for a call the owner missed, the one callLabel calls "Missed call": not
        // one answered on another device, nor one the owner made that wasn't answered
        const missed =
          message.call.missed === true && message.call.answeredElsewhere !== true && direction !== "outgoing";
        shown.call = {
          ...(direction ? { direction } : {}),
          ...(message.call.video === true ? { video: true } : {}),
          ...(missed ? { missed: true } : {}),
          ...(sided ? { sided } : {}),
        };
        // The side Viber shows the call on, which a swapped view mirrors like any message
        if (sided) shown.isOwner = message.call.outgoing !== swapped;
      }
      break;

    case "system":
      shown.type = "system";
      shown.content =
        message.text && message.text !== NO_TEXT
          ? escapeHtml(message.text)
          : `<em>${UNREAD_NOTICE} — details not in this export</em>`;
      break;

    case "image":
    case "video":
      if (present) {
        shown.type = "media";
        shown.mediaUrl = mediaKey(path);
        shown.content = message.caption ? textToHtml(message.caption) : "";
      } else {
        shown.content = missingNote(message, KIND_LABEL[message.kind]);
      }
      break;

    case "voice": {
      const length = formatDuration(message.media?.durationMs);
      shown.content = present
        ? `${KIND_LABEL.voice}${length ? ` ${length}` : ""}`
        : missingNote(message, KIND_LABEL.voice);
      shown.attachment = {
        kind: "audio",
        ...(present ? { key: mediaKey(path) } : {}),
        ...(isNumber(message.media?.durationMs) ? { durationMs: message.media.durationMs } : {}),
      };
      break;
    }

    case "file": {
      const name = message.media?.name ?? (path ? baseName(path) : undefined);
      shown.content = present
        ? `${KIND_LABEL.file} ${escapeHtml(name ?? "File")}`
        : missingNote(message, KIND_LABEL.file);
      shown.attachment = {
        kind: "file",
        ...(present ? { key: mediaKey(path) } : {}),
        ...(name ? { name } : {}),
      };
      break;
    }

    case "sticker": {
      const stickerPath = message.sticker?.path;
      if (hasMedia(stickerPath, mediaFiles)) {
        shown.type = "media";
        shown.sticker = true;
        shown.mediaUrl = mediaKey(stickerPath);
      } else {
        shown.content = "<em>Sticker</em>";
      }
      break;
    }

    case "location": {
      const { location } = message;
      shown.content = message.text ? textToHtml(message.text) : KIND_LABEL.location;
      if (location && isNumber(location.lat) && isNumber(location.lon)) {
        shown.location = { lat: location.lat, lon: location.lon };
      }
      break;
    }

    case "contact":
      shown.content = `${KIND_LABEL.contact}${message.contact?.name ? ` ${escapeHtml(message.contact.name)}` : ""}`;
      if (message.contact?.name || message.contact?.number) {
        shown.contactCard = { name: message.contact.name, number: message.contact.number };
      }
      break;

    case "link":
      shown.content = textToHtml(message.text ?? message.link?.url ?? "");
      if (message.link?.url) {
        shown.link = { url: message.link.url, ...(message.link.title ? { title: message.link.title } : {}) };
      }
      break;

    case "text":
    case "post":
      shown.content = textToHtml(message.text ?? "");
      break;

    default:
      // A kind a later exporter version may add: show its text if it has any
      shown.content = message.text
        ? textToHtml(message.text)
        : `<em>Unsupported message (${escapeHtml(message.kind)})</em>`;
  }

  return shown;
}

/**
 * The displayed form of the first `limit` messages of a Viber chat (newest first). A
 * message Viber kept once for each edit (see edits.ts) is shown once, where and when it
 * was sent, with its edits listed on it; its edit records aren't bubbles of their own.
 */
export function processViberMessages(messages: ViberMsg[], options: ProcessOptions): ProcessedMessage[] {
  const { ownerId, swapped, mediaFiles, limit } = options;
  const end = limit ? Math.min(limit, messages.length) : messages.length;
  const folds = findViberEditFolds(messages);
  const shown: ProcessedMessage[] = [];
  for (let i = 0; i < end; i++) {
    const message = messages[i];
    if (folds.into.has(message.id)) continue;
    const processed = processMessage(message, ownerId, swapped, mediaFiles);
    const edits = folds.edits.get(message.id);
    if (edits) {
      processed.edited = true;
      processed.mergedIds = edits.map((edit) => edit.id);
      processed.edits = edits.map((edit) => ({
        timestamp: isoTime(edit.timestamp),
        text: plainViberText(edit.text ?? ""),
      }));
    }
    shown.push(processed);
  }
  return shown;
}

/** One plain-text line about a message, for the conversation list. */
export function viberPreview(message: ViberMsg | undefined): string {
  if (!message) return "";
  const caption = message.caption ? ` ${plainViberText(message.caption)}` : "";
  switch (message.kind) {
    case "call":
      return message.call
        ? oneLine(`\u{1F4DE} ${withLength(callLabel(message), callLength(message))}`, PREVIEW_MAX_LENGTH)
        : `${KIND_LABEL.call}${message.peerName ? ` ${message.peerName}` : ""}`;
    case "system":
      return message.text && message.text !== NO_TEXT
        ? oneLine(message.text, PREVIEW_MAX_LENGTH)
        : UNREAD_NOTICE;
    case "image":
    case "video":
      return oneLine(`${KIND_LABEL[message.kind]}${caption}`, PREVIEW_MAX_LENGTH);
    case "voice":
    case "sticker":
    case "location":
      return KIND_LABEL[message.kind];
    case "file":
      return oneLine(`${KIND_LABEL.file} ${message.media?.name ?? ""}`, PREVIEW_MAX_LENGTH);
    case "contact":
      return oneLine(`${KIND_LABEL.contact} ${message.contact?.name ?? ""}`, PREVIEW_MAX_LENGTH);
    case "link":
      return oneLine(
        // An export may write null for no text: fall back to the link then, as for undefined
        typeof message.text === "string"
          ? plainViberText(message.text)
          : (message.link?.title ?? message.link?.url ?? ""),
        PREVIEW_MAX_LENGTH,
      );
    default:
      return oneLine(plainViberText(message.text ?? ""), PREVIEW_MAX_LENGTH);
  }
}

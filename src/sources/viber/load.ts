import { SESSION_AVATAR_PREFIX, type ChatConversation, type ChatExport, type ChatPerson, type ConversationKind } from "../../model/chat";
import { readJsonFile } from "../../utils/fileParser";
import { randomId } from "../../utils/random";
import { viberReactions } from "./reactions";
import { isoTime } from "./text";
import type { ViberChat, ViberContact, ViberExport, ViberMessage, ViberMsg } from "./types";

export const VIBER_EXPORT_FILE = "viber_export.json";
export const VIBER_FORMAT = "viberpc-export";
/** The newest version of the exporter's format this adapter reads. */
export const VIBER_VERSION = 1;
export const VIBER_SELF = "viber:self";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

/** Whether parsed JSON is a ViberPC-Export file (whatever its version). */
export function isViberJson(parsed: unknown): boolean {
  return isRecord(parsed) && parsed.format === VIBER_FORMAT && Array.isArray(parsed.chats);
}

function checkVersion(data: ViberExport): void {
  if (typeof data.version !== "number" || data.version < 1 || data.version > VIBER_VERSION) {
    throw new Error(
      `Unsupported Viber export version ${String(data.version)}: this ChatLens reads version ${VIBER_VERSION}. ` +
        "Update ChatLens, or export again with a matching ViberPC-Export.",
    );
  }
}

const personId = (contactId: number) => `viber:${contactId}`;

/** A phone number with only its digits and a leading +, so spacing doesn't make two of one. */
export function normalizeNumber(number: string | undefined): string | undefined {
  const cleaned = number?.trim().replace(/[^\d+]/g, "").replace(/(?!^)\+/g, "");
  return cleaned && /\d{5,}/.test(cleaned) ? cleaned : undefined;
}

/**
 * Where pictures chosen for this export's people and chats are kept. A person with a phone
 * number is kept by the number, which is the same person in any export from any account.
 * Viber's contact and chat IDs are only row numbers in one account's database, so the rest
 * are scoped to the account by its phone number. Without that number nothing identifies
 * the account (two owners can share a name), so they are scoped to this load alone, as
 * session-only keys: those pictures last until the page closes and are never kept, since
 * a picture given to the wrong person would be worse than choosing it again.
 */
function avatarKeys(data: ViberExport) {
  const account = normalizeNumber(data.self?.number);
  const scope = account
    ? `viber:account:${encodeURIComponent(account)}`
    : `${SESSION_AVATAR_PREFIX}viber:${randomId()}`;
  const byNumber = (number: string | undefined) => {
    const normalized = normalizeNumber(number);
    return normalized ? `viber:tel:${normalized}` : undefined;
  };
  return {
    contact: (id: number) => byNumber(data.contacts?.[String(id)]?.number) ?? `${scope}:contact:${id}`,
    owner: () => byNumber(data.self?.number) ?? `${scope}:self`,
    unknown: () => `${scope}:unknown`,
    chat: (id: number) => `${scope}:chat:${id}`,
  };
}

/** A person's name for display: the contact's name, else their number. */
function nameOf(contact: ViberContact | undefined): string | null {
  return contact?.name?.trim() || contact?.number?.trim() || null;
}

/** The chat's messages newest first. The exporter writes them in order, and ties (messages in the same millisecond) keep it. */
function newestFirst(messages: ViberMessage[]): ViberMessage[] {
  let sorted = true;
  for (let i = 1; i < messages.length; i++) {
    if (messages[i].timestamp < messages[i - 1].timestamp) {
      sorted = false;
      break;
    }
  }
  // Array.prototype.sort is stable, so equal times stay in the exporter's order
  const ordered = sorted ? messages : [...messages].sort((a, b) => a.timestamp - b.timestamp);
  return [...ordered].reverse();
}

function conversationKind(chat: ViberChat): ConversationKind | undefined {
  return chat.type === "direct" || chat.type === "group" || chat.type === "community"
    ? chat.type
    : undefined;
}

/** Puts a Viber export into the shared model. */
export function toChatExport(data: ViberExport, mediaFiles?: Map<string, File>): ChatExport {
  checkVersion(data);

  const contacts = data.contacts ?? {};
  const selfIds = new Set((data.self?.contactIds ?? []).map(String));
  const contactName = (id: number | undefined) =>
    id === undefined ? null : nameOf(contacts[String(id)]);
  const ownerName = data.self?.name?.trim() || "You";
  const keys = avatarKeys(data);

  // Everyone the export names, and the owner, with where their pictures are kept
  const people: Record<string, ChatPerson> = {};
  for (const [id, contact] of Object.entries(contacts)) {
    if (selfIds.has(id) || !/^\d+$/.test(id)) continue;
    people[personId(Number(id))] = {
      ...(contact.name?.trim() ? { name: contact.name.trim() } : {}),
      ...(contact.number?.trim() ? { number: contact.number.trim() } : {}),
      avatarKey: keys.contact(Number(id)),
    };
  }
  people[VIBER_SELF] = {
    ...(data.self?.name?.trim() ? { name: data.self.name.trim() } : {}),
    ...(data.self?.number?.trim() ? { number: data.self.number.trim() } : {}),
    avatarKey: keys.owner(),
  };
  people["viber:unknown"] = { avatarKey: keys.unknown() };
  // Someone the messages name but the contacts don't still gets a key of this account
  const known = (id: number) => {
    const person = personId(id);
    if (!people[person] && !selfIds.has(String(id))) people[person] = { avatarKey: keys.contact(id) };
    return person;
  };

  const conversations: ChatConversation[] = data.chats.map((chat) => {
    const kind = conversationKind(chat);
    // Who wrote each message, so a quote of one can say whose words it quotes
    const authors = new Map<string, string | null>();
    for (const message of chat.messages) {
      if (message.kind === "call") continue;
      const mine =
        message.outgoing === true ||
        (message.authorId !== undefined && selfIds.has(String(message.authorId)));
      authors.set(String(message.id), mine ? ownerName : contactName(message.authorId));
    }
    const messageIds = new Set(chat.messages.map((message) => String(message.id)));

    const messages = newestFirst(chat.messages).map((message): ViberMsg => {
      // A call records no author and no direction: it is shown from the other party
      const isCall = message.kind === "call";
      const mine =
        !isCall &&
        (message.outgoing === true ||
          (message.authorId !== undefined && selfIds.has(String(message.authorId))));
      const other = isCall ? message.peerId : message.authorId;
      const from = mine ? VIBER_SELF : other === undefined ? "viber:unknown" : known(other);

      const replyId = message.replyTo?.messageId;
      const converted: ViberMsg = {
        id: String(message.id),
        timestamp: message.timestamp,
        kind: message.kind,
        from,
        authorName: mine || isCall ? null : contactName(message.authorId),
        outgoing: mine,
      };
      if (isCall) {
        converted.peerName = contactName(message.peerId);
        const sided = typeof message.outgoing === "boolean";
        if (isRecord(message.call) || sided) {
          converted.call = {
            ...(isRecord(message.call) ? message.call : {}),
            ...(sided ? { outgoing: message.outgoing } : {}),
          };
        }
      }
      if (message.text !== undefined) converted.text = message.text;
      if (message.caption !== undefined) converted.caption = message.caption;
      if (message.link) converted.link = message.link;
      if (message.media) converted.media = message.media;
      if (message.sticker) converted.sticker = message.sticker;
      if (message.replyTo) {
        // A quote points at a message only if that message is in this chat
        const inChat = replyId !== undefined && messageIds.has(String(replyId));
        converted.replyTo = {
          text: message.replyTo.text,
          messageId: inChat ? String(replyId) : undefined,
        };
        const author = inChat ? authors.get(String(replyId)) : null;
        if (author) converted.replyTo.author = author;
      }
      if (message.edited) converted.edited = true;
      if (message.forwarded) converted.forwarded = true;
      if (message.location) converted.location = message.location;
      if (message.contact) converted.contact = message.contact;
      return converted;
    });

    // A direct chat is named for the other person when the export has no title for it
    const otherId = (kind === "direct" || kind === undefined) && chat.memberIds?.length === 1 ? chat.memberIds[0] : undefined;
    const otherName = chat.memberIds?.length === 1 ? contactName(chat.memberIds[0]) : null;
    const title = chat.title?.trim() || otherName || `Chat ${chat.id}`;

    return {
      id: `viber:${chat.id}`,
      title,
      kind,
      // The other participants, plus the owner
      memberCount: kind === "group" && chat.memberIds ? chat.memberIds.length + 1 : undefined,
      // A direct chat shows the other person's picture; any other chat has its own
      ...(otherId !== undefined
        ? { contactId: known(otherId) }
        : { avatarKey: keys.chat(chat.id) }),
      reactions: viberReactions(chat, selfIds),
      lastActivity: messages[0] ? isoTime(messages[0].timestamp) : "",
      messages,
    };
  });

  return {
    source: "viber",
    ownerId: VIBER_SELF,
    people,
    exportedAt: data.exportedAt ?? "",
    conversations,
    mediaFiles,
  };
}

export function fromViberJson(parsed: unknown): ChatExport {
  if (!isViberJson(parsed)) {
    throw new Error("Invalid Viber export: expected a viber_export.json written by ViberPC-Export");
  }
  return toChatExport(parsed as ViberExport);
}

const MEDIA_DIR = "media/";

/** A media path as keys are compared: forward slashes, composed Unicode (macOS stores names decomposed). */
export function mediaKey(path: string): string {
  return path.replace(/\\/g, "/").replace(/^\.?\//, "").normalize("NFC");
}

const isExportFile = (file: File) =>
  file.name === VIBER_EXPORT_FILE || file.webkitRelativePath.endsWith(`/${VIBER_EXPORT_FILE}`);

/** Whether an uploaded folder holds a Viber export (its viber_export.json). */
export function isViberFolder(files: File[]): boolean {
  return files.some(isExportFile);
}

/**
 * Loads an export folder: viber_export.json and the media files next to it. Media is keyed
 * by its path relative to the folder holding the JSON ("media/<chat>/<file>"), which is how
 * the JSON names it.
 */
export async function loadViberFolder(
  files: File[],
  onProgress: (progress: number) => void,
): Promise<ChatExport> {
  const jsonFile = files.find(isExportFile);
  if (!jsonFile) throw new Error(`${VIBER_EXPORT_FILE} not found in directory`);

  const parsed = await readJsonFile(jsonFile, (progress) => onProgress(Math.min(progress * 0.9, 90)));
  if (!isViberJson(parsed)) {
    throw new Error("Invalid Viber export: expected a viber_export.json written by ViberPC-Export");
  }

  // Files are named from the folder the user picked; the JSON's own folder is the base
  const jsonPath = jsonFile.webkitRelativePath || jsonFile.name;
  const base = jsonPath.slice(0, jsonPath.length - VIBER_EXPORT_FILE.length);

  const mediaFiles = new Map<string, File>();
  for (const file of files) {
    const path = file.webkitRelativePath;
    if (!path || !path.startsWith(base)) continue;
    const key = mediaKey(path.slice(base.length));
    if (key.startsWith(MEDIA_DIR)) mediaFiles.set(key, file);
  }

  onProgress(100);
  return toChatExport(parsed as ViberExport, mediaFiles);
}

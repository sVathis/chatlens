/**
 * The source-neutral model ChatLens works with. Each supported chat app has an adapter
 * (src/sources/) that turns its export into a ChatExport and knows how to show its
 * messages. Everything here is plain data (plus a Map of File objects), so a loaded
 * export can be copied between tabs with structured clone.
 */

/** The chat apps ChatLens can open exports from. */
export type SourceId = "skype" | "viber";

/**
 * A message in the source's own format. The shared code only needs its ID; everything
 * else about it is the adapter's business (see SourceAdapter).
 */
export interface SourceMessage {
  /** Unique within its conversation; what deep links point at. */
  id: string;
}

/**
 * What a conversation is, where the source says so: a chat with one other person, a chat
 * with several people, a public community or channel, or an account that is not a person
 * (a bot or a system feed).
 */
export type ConversationKind = "direct" | "group" | "community" | "service";

/** Emoji sent in reaction to a message, counted by emoji. */
export interface Reaction {
  emoji: string;
  count: number;
}

export interface ChatConversation {
  /** The source's own conversation ID; what deep links point at. */
  id: string;
  title: string;
  /** Omitted when the source doesn't say. */
  kind?: ConversationKind;
  /** How many people are in a group, when the export says so. */
  memberCount?: number;
  /**
   * In a chat with one other person, that person's ID (as messages' `from` gives it), when
   * it isn't the conversation's own ID. Their picture stands for the chat.
   */
  contactId?: string;
  /**
   * Where the picture of a chat with no single other person (a group) is kept, when the
   * conversation's ID isn't unique beyond this export. See ChatPerson.avatarKey.
   */
  avatarKey?: string;
  /**
   * True for a conversation that holds nothing but emoji (and system events), such as the
   * little threads Skype records for reactions sent during a call. The conversation list
   * keeps these together, out of the way.
   */
  emojiOnly?: boolean;
  /**
   * Where the emoji of an emoji-only conversation are shown instead, as reactions on
   * messages of another conversation. Set only when every one of its emoji was placed; a
   * conversation whose emoji were placed in part, or not at all, leaves this out.
   */
  shownOn?: { conversationId: string; messageIds: string[] };
  /** Reactions to this conversation's messages, by message ID. */
  reactions?: Record<string, Reaction[]>;
  /**
   * Set while the messages haven't been read from the archive yet (a server library reads
   * them when the conversation is opened): `messages` is empty until then, and this says
   * what the conversation list shows meanwhile.
   */
  pending?: { messageCount: number; preview: string };
  /** ISO time of the newest message, or "" when there are no messages. */
  lastActivity: string;
  /**
   * Newest message first, which the viewer relies on: it shows the start of the list at
   * the bottom and loads older messages as you scroll up. An adapter puts them in this
   * order when it builds the conversation, whatever order its export lists them in.
   */
  messages: SourceMessage[];
}

/**
 * Avatar keys that begin with this are only good for the page that loaded the export: a
 * source gives one when nothing identifies the person or chat beyond this load. Pictures
 * under them are shown but never stored, so none is ever given to someone else later.
 */
export const SESSION_AVATAR_PREFIX = "session:";

/** A profile picture doesn't need more; this keeps a stray huge file out of where they are kept. */
export const MAX_AVATAR_BYTES = 5 * 1024 * 1024;

/** What the export says about a participant, beyond what their messages carry. */
export interface ChatPerson {
  name?: string;
  /** A phone number, for sources that have one. */
  number?: string;
  /**
   * Where the picture chosen for this person is kept, across exports and visits. It must
   * name the same person in any export: a source whose IDs are only unique within one
   * export (Viber's database row IDs) gives a key from the person's phone number or one
   * scoped to the exporting account. Without it, the person's ID is the key (Skype's IDs
   * are the accounts themselves).
   */
  avatarKey?: string;
}

/**
 * An attachment the viewer can show: a file the user uploaded, or one that lives somewhere
 * a URL reaches (a server library).
 */
export type MediaFile = Blob | RemoteMediaFile;

export interface RemoteMediaFile {
  url: string;
  text(): Promise<string>;
}

/**
 * An archive's attachments, keyed as the source's adapter expects. A Map of uploaded
 * files is one; so is anything that can say which keys it has without holding the files.
 */
export interface MediaFiles {
  has(key: string): boolean;
  get(key: string): MediaFile | undefined;
}

export interface ChatExport {
  source: SourceId;
  /** The exporting user's ID, which decides on which side messages appear. */
  ownerId: string;
  /** The participants, the owner included, by the ID their messages' `from` gives. */
  people?: Record<string, ChatPerson>;
  exportedAt: string;
  conversations: ChatConversation[];
  /** Attachments from the export folder, keyed as the source's adapter expects. */
  mediaFiles?: Map<string, File>;
}

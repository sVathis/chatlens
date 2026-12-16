import type {
  ChatConversation,
  ChatPerson,
  MediaFiles,
  Reaction,
  SourceId,
  SourceMessage,
} from "../model/chat";

/**
 * Where ChatLens keeps what it shows. There are two backends: in memory (an export the
 * user uploaded, gone when the tab closes) and a server library that keeps
 * imported exports on disk. The app reads through this interface so it doesn't need to
 * know which one it has.
 */

/**
 * Archive IDs that begin with this belong to the in-memory store: an uploaded export,
 * held only while the page is open. No other backend may give an archive such an ID,
 * which is how an archive's owner is told from its ID alone (see getStoreForArchive).
 */
export const MEMORY_ARCHIVE_PREFIX = "memory:";

/** One export, or several exports of the same account merged into one. */
export interface ArchiveSummary {
  /** Unique across backends; names the backend that holds it (see MEMORY_ARCHIVE_PREFIX). */
  id: string;
  source: SourceId;
  /** The exporting user's ID, which decides on which side messages appear. */
  ownerId: string;
  exportedAt: string;
  /** What to call the archive where several are listed. An upload has none. */
  label?: string;
}

/**
 * A conversation without its messages: what the conversation list needs, and no more.
 * Messages and the reactions to them are loaded separately (ArchiveStore.loadConversation),
 * so a large archive can be listed without reading all of it.
 */
export interface ConversationSummary
  extends Omit<ChatConversation, "messages" | "reactions" | "pending"> {
  messageCount: number;
  /** One line about the newest message, as the source's adapter words it. */
  preview: string;
}

/** An archive as it is opened: everything about it except its conversations' messages. */
export interface OpenedArchive {
  archive: ArchiveSummary;
  /** The participants, the owner included, by the ID messages' `from` gives. */
  people: Record<string, ChatPerson>;
  /** Every conversation, in the archive's own order, empty ones included. */
  conversations: ConversationSummary[];
}

/** What is read when a conversation is opened. */
export interface ConversationContents {
  /** In the source's own format, newest first. */
  messages: SourceMessage[];
  /** Reactions to the messages, by message ID. */
  reactions?: Record<string, Reaction[]>;
}

/**
 * Pictures the user chose for people and chats, by avatar key (see ChatPerson.avatarKey).
 * A key names the same person in every archive, so pictures don't belong to an archive.
 */
export interface AvatarBackend {
  readAll(): Promise<Record<string, Blob>>;
  /** Resolves to false when this backend has nowhere to keep pictures. */
  put(key: string, picture: Blob): Promise<boolean>;
  remove(key: string): Promise<void>;
}

/** Which archives to list. `messageId` only counts together with `conversationId`. */
export interface ArchiveFilter {
  conversationId?: string;
  messageId?: string;
}

export interface ArchiveStore {
  readonly kind: "memory" | "server";

  /**
   * The archives held, most recently changed first; or only those that have a given
   * conversation; or, with a message ID too, only those that have that message in it.
   */
  listArchives(filter?: ArchiveFilter): Promise<ArchiveSummary[]>;
  /** Reads an archive, after which its attachments can be asked for (see media). */
  openArchive(archiveId: string): Promise<OpenedArchive>;
  loadConversation(archiveId: string, conversationId: string): Promise<ConversationContents>;
  /**
   * The attachments of an archive that has been opened, or nothing when it has none (a
   * lone JSON file).
   */
  media(archiveId: string): MediaFiles | undefined;
  /**
   * Says the app no longer shows an archive, so whatever was kept to show it can go: an
   * upload itself, or what was remembered about a library archive's media. The archive
   * can be opened again unless it was an upload.
   */
  release(archiveId: string): void;

  avatars: AvatarBackend;
}

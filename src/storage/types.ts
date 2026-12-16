import type {
  ChatConversation,
  ChatPerson,
  MediaFiles,
  SourceId,
  SourceMessage,
} from "../model/chat";

/**
 * Where ChatLens keeps what it shows. There are two backends: in memory (an export the
 * user uploaded, gone when the tab closes) and, later, a server library that keeps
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
}

/**
 * A conversation without its messages: what the conversation list needs. Messages are
 * loaded separately (ArchiveStore.loadMessages), so a large archive can be listed without
 * reading all of it.
 */
export interface ConversationSummary extends Omit<ChatConversation, "messages"> {
  messageCount: number;
  /** One line about the newest message, as the source's adapter words it. */
  preview: string;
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

export interface ArchiveStore {
  readonly kind: "memory" | "server";

  listArchives(): Promise<ArchiveSummary[]>;
  /** The archive's participants, the owner included, by the ID messages' `from` gives. */
  listPeople(archiveId: string): Promise<Record<string, ChatPerson>>;
  /** Every conversation of the archive, in the archive's own order, empty ones included. */
  listConversations(archiveId: string): Promise<ConversationSummary[]>;
  /** A conversation's messages in the source's own format, newest first. */
  loadMessages(archiveId: string, conversationId: string): Promise<SourceMessage[]>;
  /** The archive's attachments, or nothing when it has none (a lone JSON file). */
  media(archiveId: string): MediaFiles | undefined;

  avatars: AvatarBackend;
}

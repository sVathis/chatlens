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

/** An export found in one of the server's source folders. */
export interface DetectedExport {
  /** Its folder, from the source folder ("" when the source folder is itself the export). */
  path: string;
  name: string;
  /** When the export's file was last written. */
  modifiedAt: string;
  sizeBytes: number;
}

/** One of the server's source folders, and what it holds. */
export interface SourceFolder {
  source: SourceId | "gmail";
  /** Whether the server was given a folder for this kind. */
  configured: boolean;
  /** Whether that folder is there to be read. */
  available: boolean;
  /** False for a kind ChatLens can't import yet: its folder is not read. */
  supported: boolean;
  exports: DetectedExport[];
}

/** What reading an export did, or would do, to an archive's messages. */
export interface ImportCounts {
  added: number;
  /** In both, and different in the newer export (an edit, a reaction, a better file). */
  updated: number;
  unchanged: number;
  /** In the archive but no longer in the export: kept. */
  keptMissing: number;
  /**
   * In both by ID, but with times too far apart to be taken for the same message: left as
   * the archive has them, and the export's version is not stored.
   */
  conflicting: number;
}

/** What importing an export would do, shown for the user to confirm before anything is written. */
export interface ImportPreview {
  source: SourceId;
  path: string;
  label: string;
  exportedAt: string;
  conversations: number;
  messages: number;
  mediaFiles: number;
  /**
   * - "new": stored as a new archive;
   * - "merge": added to the archive of the same account (`counts` says how);
   * - "already-imported": this very export is in the library, and nothing would change;
   * - "refused": the same account, but adding this export to its archive would damage it
   *   (`refusal` says why). It can be stored as a separate archive.
   */
  action: "new" | "merge" | "already-imported" | "refused";
  /** The archive it would go into, or is already in. */
  archiveId?: string;
  counts?: ImportCounts;
  refusal?: ImportRefusal;
  /**
   * Stands for exactly what this preview describes: this export as it is now, this action,
   * and the target archive as it is now. An import is asked for with it, and is refused if
   * any of that has changed since, so what runs is what was confirmed.
   */
  token: string;
}

/** Why an export can't be added to the archive of its account. */
export type ImportRefusal =
  /** The same message numbers name other messages: Viber's database was rebuilt. */
  | { reason: "renumbered"; overlapping: number; mismatched: number }
  /** The export is older than what the archive already has: it would undo newer edits. */
  | { reason: "older"; exportedAt: string; archiveExportedAt: string }
  /** The export, or the archive, doesn't say when it was made, so their order is unknown. */
  | { reason: "undated" };

export interface ImportResult {
  action: "new" | "merge" | "already-imported";
  archive: ArchiveSummary;
  counts?: ImportCounts;
}

/** One export read into an archive, from the import log. */
export interface ImportLogEntry extends ImportCounts {
  id: number;
  sourcePath: string;
  exportStamp: string;
  importedAt: string;
}

/** An archive as the Library screen lists it. */
export interface ArchiveDetails extends ArchiveSummary {
  conversations: number;
  messages: number;
  mediaFiles: number;
  /** Newest first. */
  imports: ImportLogEntry[];
}

export interface LibraryOverview {
  archives: ArchiveDetails[];
  sources: SourceFolder[];
}

/**
 * Managing a library that is kept somewhere: what is in it, what could be imported, and
 * importing and removing. Only a backend that keeps archives has one.
 */
export interface LibraryManager {
  /** The archives and the source folders as they are now (asking again is a rescan). */
  overview(): Promise<LibraryOverview>;
  previewImport(source: SourceId, path: string): Promise<ImportPreview>;
  /**
   * Does what a preview described. `separate` stores an export on its own that the preview
   * refused to merge. Rejects, changing nothing, if things are no longer as previewed.
   */
  runImport(preview: ImportPreview, options?: { separate?: boolean }): Promise<ImportResult>;
  /** Removes an archive and its media. The export it came from is not touched. */
  removeArchive(archiveId: string): Promise<void>;
}

/**
 * A finding: what an analysis made outside ChatLens (chatlens-analysis) says about one
 * message. The labels and the reason are that analysis' own: an opinion for a person to
 * check against the message, not a fact.
 */
export interface Finding {
  findingId: string;
  /** The analysis run it comes from. */
  run: string;
  source: string;
  category: string;
  severity: string;
  confidence: string;
  /** The words of the message the finding is about, as the message has them. */
  quote: string;
  /** The analysis' reason, and what it says may speak against it. Its opinion, not fact. */
  reason: string;
  caveat: string;
  timestamp: string | null;
  senderName: string | null;
  /** Whether the library has the message. The fields below are null when it doesn't. */
  inLibrary: boolean;
  archiveId: string | null;
  personKey: string | null;
  isOwner: boolean | null;
  conversationId: string | null;
  conversationTitle: string | null;
  messageId: string | null;
  /** The hash that opens the message in ChatLens. */
  link: string | null;
}

export interface FindingsResult {
  /** How many findings match in all, and how they divide. */
  total: number;
  bySeverity: Record<string, number>;
  byCategory: Record<string, number>;
  findings: Finding[];
  /** How many analysis runs the library holds: 0 means there are no findings to ask about. */
  runs: number;
  /** True while some archive is still being indexed: its messages may not be found yet. */
  indexing: boolean;
}

/** One analysis: a findings.json in the server's findings folder. */
export interface FindingRun {
  /** Its name: its folder within the findings folder. What `run` takes. */
  run: string;
  /** The sources its findings are about. */
  sources: string[];
  findings: number;
  bySeverity: Record<string, number>;
  /** The conversations its findings are about, where they say. */
  conversationIds: string[];
  /** When its file was last changed, and when ChatLens read it. */
  modifiedAt: string;
  importedAt: string;
}

/** What reading the findings folder again did. */
export interface FindingsScan {
  /** False when there is no findings folder to read (or it is empty): nothing was looked at or changed. */
  available: boolean;
  /** Runs read for the first time, or again because their file changed. */
  imported: string[];
  /** Runs kept as they were. */
  unchanged: number;
  /** Runs removed because their file is gone from the folder. */
  removed: string[];
  /** Runs that couldn't be read, and why. What was kept of them before is left alone. */
  problems: { run: string; problem: string }[];
}

export type FindingsOrder = "severity" | "newest" | "oldest";

/** Which findings to list. Every limit is optional. */
export interface FindingsFilter {
  /** Only this analysis run (FindingRun.run). */
  run?: string;
  severities?: string[];
  categories?: string[];
  /** true: only about the owner's own messages; false: only about other people's. */
  mine?: boolean;
  /** Words to find in the quote or the reason. */
  query?: string;
  order?: FindingsOrder;
  limit?: number;
  offset?: number;
}

/** Reading the findings a library keeps. Only a backend with a server has them. */
export interface FindingsReader {
  list(filter?: FindingsFilter): Promise<FindingsResult>;
  runs(): Promise<FindingRun[]>;
  /**
   * The findings about one conversation's messages in one archive, by the ID of the
   * message as the viewer shows it; the gravest first for each message.
   */
  ofConversation(archiveId: string, conversationId: string): Promise<Record<string, Finding[]>>;
  /** Has the server read its findings folder again now. */
  rescan(): Promise<FindingsScan>;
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

  /** Importing into and removing from the library, where there is one to manage. */
  library?: LibraryManager;

  /** The findings of analyses, where the backend keeps any. */
  findings?: FindingsReader;

  avatars: AvatarBackend;
}

import { MemoryArchiveStore } from "./memoryStore";
import { ServerArchiveStore, hasServer } from "./serverStore";
import { MEMORY_ARCHIVE_PREFIX, type ArchiveStore } from "./types";

export type {
  ArchiveStore,
  ArchiveSummary,
  AvatarBackend,
  ArchiveDetails,
  ConversationContents,
  ConversationSummary,
  DetectedExport,
  Finding,
  FindingRun,
  FindingsFilter,
  FindingsOrder,
  FindingsReader,
  FindingsResult,
  FindingsScan,
  ImportCounts,
  ImportLogEntry,
  ImportPreview,
  ImportResult,
  LibraryManager,
  LibraryOverview,
  OpenedArchive,
  SourceFolder,
} from "./types";
export { MEMORY_ARCHIVE_PREFIX } from "./types";
export { MemoryArchiveStore } from "./memoryStore";
export { ServerArchiveStore, hasServer } from "./serverStore";

/**
 * Where uploaded exports are held. There is always one, whatever else is in use: an
 * upload stays in the page even when a server library is the active backend.
 */
export const memoryArchives = new MemoryArchiveStore();

let active: ArchiveStore = memoryArchives;

/**
 * The backend the app lists archives from and keeps contact pictures in. To read an
 * archive you already have the ID of, ask getStoreForArchive instead: the archive may be
 * an upload, which this backend doesn't hold.
 */
export function getArchiveStore(): ArchiveStore {
  return active;
}

/** Chooses the backend, at start-up (or in a test). */
export function setArchiveStore(store: ArchiveStore): void {
  active = store;
}

/**
 * Finds out, once, at start-up, whether the page is served by a ChatLens server, and reads
 * from its library if so. Anywhere else (GitHub Pages, the dev server on its own) the app
 * stays the upload-only viewer.
 */
export async function connectArchiveStore(apiBase: string): Promise<ArchiveStore> {
  if (await hasServer(apiBase)) active = new ServerArchiveStore(apiBase);
  return active;
}

/**
 * The backend that holds an archive, by its ID: the in-memory store for an uploaded
 * export, whichever backend is active, and the active backend for any other. An upload
 * that was let go of is still the in-memory store's to answer for (it has nothing), so
 * its ID never reaches a server.
 */
export function getStoreForArchive(archiveId: string): ArchiveStore {
  return archiveId.startsWith(MEMORY_ARCHIVE_PREFIX) ? memoryArchives : active;
}

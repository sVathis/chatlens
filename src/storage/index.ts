import { MemoryArchiveStore } from "./memoryStore";
import type { ArchiveStore } from "./types";

export type { ArchiveStore, ArchiveSummary, AvatarBackend, ConversationSummary } from "./types";
export { MemoryArchiveStore } from "./memoryStore";

/** Where uploaded exports are held. There is always one, whatever else is in use. */
export const memoryArchives = new MemoryArchiveStore();

let active: ArchiveStore = memoryArchives;

/** The backend the app reads from. */
export function getArchiveStore(): ArchiveStore {
  return active;
}

/** Chooses the backend, at start-up (or in a test). */
export function setArchiveStore(store: ArchiveStore): void {
  active = store;
}

import { create } from "zustand";
import { getArchiveStore, type ArchiveSummary } from "../storage";
import type { DeepLinkTarget } from "../utils/deepLink";
import { useMessageStore } from "./messageStore";

/**
 * The server's library, when the page is served by a ChatLens server: which archives it
 * has, and opening the right one. Without a server none of this does anything, and
 * ChatLens is the upload-only viewer it always was.
 */
interface LibraryState {
  /** Whether a server keeps a library for this page (decided once, before the app shows). */
  available: boolean;
  /** "idle" until `start`; "loading" while the archives are being listed. */
  status: "idle" | "loading" | "ready" | "failed";
  archives: ArchiveSummary[];
  error: string | null;
  /**
   * Lists the archives and opens one: the archive that has the conversation the URL links
   * to, else the most recently changed. Does nothing without a server.
   */
  start: () => Promise<void>;
}

/** The archive to show a link in: the first that has its conversation, if any does. */
async function archiveFor(link: DeepLinkTarget): Promise<ArchiveSummary | undefined> {
  const [first] = await getArchiveStore().listArchives({ conversationId: link.conversationId });
  return first;
}

const linkKey = (link: DeepLinkTarget) => `${link.conversationId}\n${link.messageId ?? ""}`;
/** The link another archive was last looked for, so it isn't looked for over and over. */
let lookedFor: string | null = null;

/**
 * A link to a conversation the open archive doesn't have may belong to another archive of
 * the library (a report made from the Viber archive while the Skype one is on screen):
 * open that one, and the link completes there. If no archive has it, the error stays.
 */
async function followLinkToItsArchive() {
  const { navigationError, requestedDeepLink: link, archiveId } = useMessageStore.getState();
  if (navigationError?.kind !== "conversation-not-found" || !link) return;
  if (lookedFor === linkKey(link)) return;
  lookedFor = linkKey(link);

  try {
    const archive = await archiveFor(link);
    const now = useMessageStore.getState();
    // The user moved on while the library was asked
    if (now.requestedDeepLink !== link || now.archiveId !== archiveId) return;
    if (archive && archive.id !== archiveId) await now.openArchive(archive.id);
  } catch (error) {
    console.error("[library] Couldn't look for the link's archive:", error);
  }
}

const SOURCE_NAMES: Record<ArchiveSummary["source"], string> = { skype: "Skype", viber: "Viber" };

/** What an archive is called where several are listed. */
export function archiveLabel(archive: ArchiveSummary): string {
  return archive.label || SOURCE_NAMES[archive.source];
}

let watching = false;

export const useLibraryStore = create<LibraryState>((set, get) => ({
  available: false,
  status: "idle",
  archives: [],
  error: null,

  start: async () => {
    const store = getArchiveStore();
    if (store.kind !== "server" || get().status === "loading") return;

    set({ available: true, status: "loading", error: null });
    try {
      const archives = await store.listArchives();
      const link = useMessageStore.getState().requestedDeepLink;
      const wanted = (link && (await archiveFor(link))) || archives[0];
      set({ archives, status: "ready" });

      if (!watching) {
        watching = true;
        useMessageStore.subscribe(() => void followLinkToItsArchive());
      }
      // Unless the user has put something on screen meanwhile
      if (wanted && !useMessageStore.getState().exportData) {
        await useMessageStore.getState().openArchive(wanted.id);
      }
    } catch (error) {
      console.error("[library] Couldn't list the archives:", error);
      set({
        status: "failed",
        error: error instanceof Error ? error.message : "The library couldn't be read.",
      });
    }
  },
}));

/** Whether the library is being read, so there is nothing to show yet. */
export function useLibraryBusy(): boolean {
  const busy = useLibraryStore(
    (state) => state.available && (state.status === "idle" || state.status === "loading"),
  );
  const archiveOpening = useMessageStore((state) => state.archiveOpening);
  return busy || archiveOpening;
}

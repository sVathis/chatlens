import { create } from "zustand";
import { leaveLink } from "../hooks/useDeepLinkNavigation";
import { MEMORY_ARCHIVE_PREFIX, getArchiveStore, type ArchiveSummary } from "../storage";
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
   * Lists the archives and opens one: the archive that has the message the URL links to,
   * else the most recently changed. Does nothing without a server.
   */
  start: () => Promise<void>;
  /**
   * Opens the archive the user picked. Their choice comes before any link: the link in
   * the URL is left, and a search for its archive that is still under way is dropped, so
   * nothing takes them back to where the link pointed.
   */
  chooseArchive: (archiveId: string) => Promise<void>;
  /**
   * Lists the archives again, after one was imported or removed. If the archive on screen
   * is gone, another takes its place, or the upload screen when none is left. If it is the
   * archive an import changed (`changedArchiveId`), it is read again.
   */
  refresh: (changedArchiveId?: string) => Promise<void>;
  /** Whether the Library screen (importing, removing) is open. */
  screenOpen: boolean;
  openScreen: () => void;
  closeScreen: () => void;
}

/**
 * The archive to show a link in. Two exports of one account have the same conversations
 * but not all the same messages, so an archive that has the linked message comes first.
 * Failing that, unless `exact`, one that at least has the conversation: there the user is
 * told the message is missing, rather than that the conversation is.
 */
async function archiveFor(link: DeepLinkTarget, exact: boolean): Promise<ArchiveSummary | undefined> {
  const store = getArchiveStore();
  const { conversationId, messageId } = link;
  if (messageId !== null) {
    const [withMessage] = await store.listArchives({ conversationId, messageId });
    if (withMessage || exact) return withMessage;
  }
  const [withConversation] = await store.listArchives({ conversationId });
  return withConversation;
}

/** Counts the searches for a link's archive, so one that was overtaken is dropped. */
let searches = 0;
/** The navigation request (and the archive it failed in) last searched for: once is enough. */
let searched: { request: number; archiveId: string | null } | null = null;

/**
 * A link the open archive can't show may belong to another archive of the library: a
 * report made from the Viber archive while the Skype one is on screen, or a message only
 * an older export of the same account has. Open that one, and the link completes there.
 * If no archive has it, the error stays.
 */
async function followLinkToItsArchive() {
  const state = useMessageStore.getState();
  const { navigationError, requestedDeepLink: link, archiveId } = state;
  const kind = navigationError?.kind;
  if (!link || (kind !== "conversation-not-found" && kind !== "message-not-found")) return;
  // An archive on its way is given the chance to show the link first
  if (state.archiveOpening) return;

  const request = state.navigationRequestCount;
  if (searched?.request === request && searched.archiveId === archiveId) return;
  searched = { request, archiveId };
  const search = ++searches;

  try {
    // A missing message is only worth leaving this archive for one that has it
    const archive = await archiveFor(link, kind === "message-not-found");
    // The user chose an archive, or another link came, while the library was asked
    if (search !== searches) return;
    const now = useMessageStore.getState();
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
    // A fresh look at the library: nothing has been searched for in it yet
    searches++;
    searched = null;
    try {
      const archives = await store.listArchives();
      const link = useMessageStore.getState().requestedDeepLink;
      const wanted = (link && (await archiveFor(link, false))) || archives[0];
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

  chooseArchive: async (archiveId) => {
    searches++;
    searched = null;
    leaveLink();
    await useMessageStore.getState().openArchive(archiveId);
  },

  refresh: async (changedArchiveId) => {
    const store = getArchiveStore();
    if (store.kind !== "server") return;
    const archives = await store.listArchives();
    set({ archives, status: "ready", error: null });

    const { archiveId, unloadExport, openArchive } = useMessageStore.getState();
    const onScreen = archiveId !== null && !archiveId.startsWith(MEMORY_ARCHIVE_PREFIX);
    if (!onScreen) return;

    // The archive on screen may be the one that was just removed
    if (!archives.some((archive) => archive.id === archiveId)) {
      searches++;
      leaveLink();
      unloadExport();
      if (archives[0]) await openArchive(archives[0].id);
      return;
    }

    // Or the one an import was just merged into: what is on screen is the archive as it
    // was. Read it again, and go back to the conversation that was open. A link in the URL
    // is resolved anew, so a message the import brought is found
    if (changedArchiveId === archiveId) {
      const before = useMessageStore.getState().selectedConversationId;
      searched = null;
      await openArchive(archiveId);
      const now = useMessageStore.getState();
      if (
        before &&
        !now.requestedDeepLink &&
        now.archiveId === archiveId &&
        now.selectedConversationId !== before &&
        now.conversations.some((conversation) => conversation.id === before)
      ) {
        now.selectConversation(before);
      }
    }
  },

  screenOpen: false,
  openScreen: () => set({ screenOpen: true }),
  closeScreen: () => set({ screenOpen: false }),
}));

/** Whether the library is being read, so there is nothing to show yet. */
export function useLibraryBusy(): boolean {
  const busy = useLibraryStore(
    (state) => state.available && (state.status === "idle" || state.status === "loading"),
  );
  const archiveOpening = useMessageStore((state) => state.archiveOpening);
  return busy || archiveOpening;
}

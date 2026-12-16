import { create } from "zustand";
import type { ChatConversation, ChatExport } from "../model/chat";
import { getStoreForArchive, memoryArchives } from "../storage";
import type { ProcessedMessage } from "../types/messages";
import { debugLog } from "../utils/debug";
import type { DeepLinkTarget } from "../utils/deepLink";
import { findRawMessageIndex } from "../utils/messageLocator";

interface ProcessedMessagesCache {
  [conversationId: string]: {
    normal: ProcessedMessage[];
    swapped: ProcessedMessage[];
  };
}

export type NavigationErrorKind =
  | "invalid-link"
  | "conversation-not-found"
  | "conversation-empty"
  | "message-not-found";

export interface NavigationError {
  kind: NavigationErrorKind;
  message: string;
}

/** A deep-link target resolved against the loaded export. */
export interface NavigationTarget {
  /** Increments for every navigation, so repeated links to the same message re-run. */
  requestId: number;
  conversationId: string;
  /** Original message ID that was requested. */
  messageId: string;
  /** Position of the message in `ChatConversation.messages`. */
  rawIndex: number;
  /** "pending" until the message list has scrolled to and highlighted the target. */
  status: "pending" | "done";
}

interface MessageStore {
  conversations: ChatConversation[];
  selectedConversationId: string | null;
  exportData: ChatExport | null;
  /** The loaded export's ID in the archive store, which is where its media is asked for. */
  archiveId: string | null;
  /** An archive is being read from the archive store (see openArchive). */
  archiveOpening: boolean;
  /**
   * Goes up each time an archive is put on screen, the same one read again included (after
   * an import changed it): what was worked out from the earlier reading is then stale.
   */
  archiveRevision: number;
  /** The archive last asked for: the one being opened, or the one that couldn't be. */
  archiveAsked: string | null;
  /**
   * Why the archive last asked for couldn't be opened. Whatever was on screen before
   * stays there.
   */
  archiveError: string | null;
  /** The conversation whose messages couldn't be read, and why. */
  conversationError: { conversationId: string; message: string } | null;
  swappedRoles: Record<string, boolean>;
  processedMessagesCache: ProcessedMessagesCache;
  /**
   * The deep link the URL currently asks for. Kept after it is resolved (or fails to
   * resolve), so loading a different export re-resolves it. While no export is
   * loaded, it is the link waiting for one.
   */
  requestedDeepLink: DeepLinkTarget | null;
  navigationTarget: NavigationTarget | null;
  navigationError: NavigationError | null;
  navigationRequestCount: number;
  setExportData: (data: ChatExport) => void;
  /**
   * Shows an archive from the archive store. Its conversations are listed at once; each
   * one's messages are read when it is first opened (see ChatConversation.pending).
   */
  openArchive: (archiveId: string) => Promise<void>;
  /** Reads a conversation's messages, if they haven't been read yet. */
  loadConversation: (conversationId: string) => Promise<void>;
  /** Forgets the loaded export (to load another one); keeps the requested link. */
  unloadExport: () => void;
  selectConversation: (id: string) => void;
  getSelectedConversation: () => ChatConversation | null;
  toggleRoleSwap: (conversationId: string) => void;
  isRoleSwapped: (conversationId: string) => boolean;
  cacheProcessedMessages: (
    conversationId: string,
    messages: ProcessedMessage[],
    isSwapped: boolean,
  ) => void;
  getProcessedMessages: (
    conversationId: string,
    isSwapped: boolean,
  ) => ProcessedMessage[] | null;
  requestNavigation: (target: DeepLinkTarget) => void;
  /** Scrolls to the current navigation target again (e.g. after a role swap). */
  renavigate: () => void;
  completeNavigation: (requestId: number) => void;
  clearNavigation: () => void;
  setNavigationError: (error: NavigationError | null) => void;
}

type NavigationState = Pick<
  MessageStore,
  | "selectedConversationId"
  | "navigationTarget"
  | "navigationError"
  | "navigationRequestCount"
>;

/**
 * Resolves a deep link against the loaded export: exact conversation ID, then exact
 * message ID. Never falls back to a different conversation or message silently.
 */
function resolveDeepLink(
  target: DeepLinkTarget,
  exportData: ChatExport,
  conversations: ChatConversation[],
  currentSelection: string | null,
  requestCount: number,
): NavigationState {
  const requestId = requestCount + 1;
  const base = {
    navigationTarget: null,
    navigationRequestCount: requestId,
  };

  const conversation = conversations.find((c) => c.id === target.conversationId);
  if (!conversation) {
    const existsButEmpty = exportData.conversations.some(
      (c) => c.id === target.conversationId,
    );
    return {
      ...base,
      selectedConversationId: currentSelection,
      navigationError: existsButEmpty
        ? {
            kind: "conversation-empty",
            message: `Conversation "${target.conversationId}" exists in this export but has no messages.`,
          }
        : {
            kind: "conversation-not-found",
            message: `Conversation "${target.conversationId}" was not found in the loaded export. Make sure you loaded the export the link was created from.`,
          },
    };
  }

  // The message can't be looked for until the conversation has been read: open the
  // conversation, and loadConversation resolves the link again when it has
  if (target.messageId === null || conversation.pending) {
    return { ...base, selectedConversationId: conversation.id, navigationError: null };
  }

  const rawIndex = findRawMessageIndex(conversation.messages, target.messageId);
  if (rawIndex === -1) {
    return {
      ...base,
      selectedConversationId: conversation.id,
      navigationError: {
        kind: "message-not-found",
        message: `Message "${target.messageId}" was not found in this conversation. It may have been deleted or the link may come from a different export.`,
      },
    };
  }

  debugLog("[messageStore] Resolved deep link:", {
    conversationId: conversation.id,
    messageId: target.messageId,
    rawIndex,
  });

  return {
    ...base,
    selectedConversationId: conversation.id,
    navigationError: null,
    navigationTarget: {
      requestId,
      conversationId: conversation.id,
      messageId: target.messageId,
      rawIndex,
      status: "pending",
    },
  };
}

/** Counts the archives asked for, so a slow answer for an earlier one is dropped. */
let opening = 0;
/** The conversations being read now, so none is asked for twice. */
const reading = new Set<string>();

/**
 * Tells the archive's store it is no longer shown: an upload is let go of, and what was
 * remembered about a library archive's media is forgotten. The library keeps the archive.
 */
function release(archiveId: string | null) {
  if (archiveId) getStoreForArchive(archiveId).release(archiveId);
}

/** How many messages a conversation has, read or not. */
export function messageCountOf(conversation: ChatConversation): number {
  return conversation.pending?.messageCount ?? conversation.messages?.length ?? 0;
}

/** The state that shows an export: its conversations, the one opened, and the URL's link. */
function shown(
  data: ChatExport,
  archiveId: string,
  { requestedDeepLink, navigationRequestCount, navigationError, archiveRevision }: MessageStore,
): Partial<MessageStore> {
  const filteredConversations = data.conversations.filter((conv) => messageCountOf(conv) > 0);

  // Most recently active first
  filteredConversations.sort(
    (a, b) => new Date(b.lastActivity).getTime() - new Date(a.lastActivity).getTime(),
  );

  // Open the most recently active conversation, but not an emoji-only thread, which the
  // list keeps out of the way
  const selectedId =
    (filteredConversations.find((c) => !c.emojiOnly) ?? filteredConversations[0])?.id || null;

  // Complete the link in the URL: opened before any export was loaded, or not
  // found in the previously loaded export
  const navigation: Partial<NavigationState> = requestedDeepLink
    ? resolveDeepLink(
        requestedDeepLink,
        data,
        filteredConversations,
        selectedId,
        navigationRequestCount,
      )
    : {
        navigationTarget: null,
        // A malformed link is still worth reporting once the export is loaded
        navigationError: navigationError?.kind === "invalid-link" ? navigationError : null,
      };

  return {
    exportData: data,
    archiveId,
    archiveRevision: archiveRevision + 1,
    archiveOpening: false,
    archiveError: null,
    conversationError: null,
    conversations: filteredConversations,
    selectedConversationId: selectedId,
    processedMessagesCache: {},
    ...navigation,
  };
}

export const useMessageStore = create<MessageStore>((set, get) => ({
  conversations: [],
  selectedConversationId: null,
  exportData: null,
  archiveId: null,
  archiveRevision: 0,
  archiveOpening: false,
  archiveAsked: null,
  archiveError: null,
  conversationError: null,
  swappedRoles: {},
  processedMessagesCache: {},
  requestedDeepLink: null,
  navigationTarget: null,
  navigationError: null,
  navigationRequestCount: 0,

  setExportData: (data) => {
    opening++;
    // An uploaded export is held in memory, in place of the one it replaces
    release(get().archiveId);
    const archive = memoryArchives.add(data);
    set(shown(data, archive.id, get()));
  },

  openArchive: async (archiveId) => {
    const ticket = ++opening;
    set({ archiveOpening: true, archiveAsked: archiveId, archiveError: null });
    try {
      const opened = await getStoreForArchive(archiveId).openArchive(archiveId);
      // Another archive (or an upload) was asked for meanwhile
      if (ticket !== opening) return;

      const data: ChatExport = {
        source: opened.archive.source,
        ownerId: opened.archive.ownerId,
        people: opened.people,
        exportedAt: opened.archive.exportedAt,
        conversations: opened.conversations.map(({ messageCount, preview, ...conversation }) => ({
          ...conversation,
          messages: [],
          ...(messageCount > 0 ? { pending: { messageCount, preview } } : {}),
        })),
      };
      const previous = get().archiveId;
      if (previous !== archiveId) release(previous);
      set({ ...shown(data, archiveId, get()), swappedRoles: {} });
    } catch (error) {
      if (ticket !== opening) return;
      console.error("[messageStore] Couldn't open the archive:", error);
      set({
        archiveOpening: false,
        archiveError: error instanceof Error ? error.message : "The archive couldn't be opened.",
      });
    }
  },

  loadConversation: async (conversationId) => {
    const { archiveId, archiveRevision, conversations } = get();
    // One reading of an archive, not just the archive: after an import the same archive
    // is read again, and what was asked of the earlier reading is no longer wanted
    const key = `${archiveId}\n${archiveRevision}\n${conversationId}`;
    const current = (state: MessageStore) =>
      state.archiveId === archiveId && state.archiveRevision === archiveRevision;
    if (!archiveId || reading.has(key)) return;
    if (!conversations.find((c) => c.id === conversationId)?.pending) return;

    reading.add(key);
    set({ conversationError: null });
    try {
      const contents = await getStoreForArchive(archiveId).loadConversation(
        archiveId,
        conversationId,
      );
      set((state) => {
        // The archive was closed, replaced or read again while this was being read
        if (!current(state) || !state.exportData) return {};
        const unread = state.conversations.find((c) => c.id === conversationId);
        if (!unread?.pending) return {};

        // eslint-disable-next-line @typescript-eslint/no-unused-vars -- read now, so no longer pending
        const { pending, ...rest } = unread;
        const read: ChatConversation = {
          ...rest,
          messages: contents.messages,
          ...(contents.reactions ? { reactions: contents.reactions } : {}),
        };
        const replace = (c: ChatConversation) => (c.id === conversationId ? read : c);
        const conversationList = state.conversations.map(replace);
        const exportData = {
          ...state.exportData,
          conversations: state.exportData.conversations.map(replace),
        };
        const cache = { ...state.processedMessagesCache };
        delete cache[conversationId];

        // A link to a message here has been waiting for the messages
        const link = state.requestedDeepLink;
        const waiting =
          link !== null &&
          link.conversationId === conversationId &&
          link.messageId !== null &&
          state.selectedConversationId === conversationId &&
          !state.navigationTarget &&
          !state.navigationError;
        return {
          conversations: conversationList,
          exportData,
          processedMessagesCache: cache,
          ...(waiting
            ? resolveDeepLink(
                link,
                exportData,
                conversationList,
                conversationId,
                state.navigationRequestCount,
              )
            : {}),
        };
      });
    } catch (error) {
      console.error("[messageStore] Couldn't read the conversation:", error);
      // A failure of an earlier reading says nothing about this one
      if (current(get())) {
        set({
          conversationError: {
            conversationId,
            message:
              error instanceof Error ? error.message : "The conversation couldn't be read.",
          },
        });
      }
    } finally {
      reading.delete(key);
    }
  },

  unloadExport: () => {
    opening++;
    release(get().archiveId);
    set({
      exportData: null,
      archiveId: null,
      archiveOpening: false,
      archiveAsked: null,
      archiveError: null,
      conversationError: null,
      conversations: [],
      selectedConversationId: null,
      swappedRoles: {},
      processedMessagesCache: {},
      navigationTarget: null,
      navigationError: null,
    });
  },

  selectConversation: (id) => {
    debugLog("[messageStore] Selecting conversation:", { conversationId: id });
    set((state) => ({
      selectedConversationId: id,
      // A target in another conversation no longer applies
      navigationTarget:
        state.navigationTarget?.conversationId === id ? state.navigationTarget : null,
      navigationError: null,
      // Choosing a conversation again is how reading it is tried again
      conversationError: null,
    }));
  },

  getSelectedConversation: () => {
    const { conversations, selectedConversationId } = get();
    return conversations.find((c) => c.id === selectedConversationId) || null;
  },

  toggleRoleSwap: (conversationId) => {
    set((state) => {
      const newCache = { ...state.processedMessagesCache };
      delete newCache[conversationId];
      const newSwappedState = !state.swappedRoles[conversationId];

      return {
        swappedRoles: {
          ...state.swappedRoles,
          [conversationId]: newSwappedState,
        },
        processedMessagesCache: newCache,
      };
    });
  },

  isRoleSwapped: (conversationId) => {
    return get().swappedRoles[conversationId] || false;
  },

  cacheProcessedMessages: (conversationId, messages, isSwapped) => {
    set((state) => ({
      processedMessagesCache: {
        ...state.processedMessagesCache,
        [conversationId]: {
          ...state.processedMessagesCache[conversationId],
          [isSwapped ? "swapped" : "normal"]: messages,
        },
      },
    }));
  },

  getProcessedMessages: (conversationId, isSwapped) => {
    const cache = get().processedMessagesCache[conversationId];
    return cache?.[isSwapped ? "swapped" : "normal"] ?? null;
  },

  requestNavigation: (target) => {
    const { exportData, conversations, selectedConversationId, navigationRequestCount } =
      get();

    if (!exportData) {
      set({ requestedDeepLink: target, navigationTarget: null, navigationError: null });
      return;
    }

    set({
      requestedDeepLink: target,
      ...resolveDeepLink(
        target,
        exportData,
        conversations,
        selectedConversationId,
        navigationRequestCount,
      ),
    });
  },

  renavigate: () => {
    set((state) =>
      state.navigationTarget
        ? {
            navigationRequestCount: state.navigationRequestCount + 1,
            navigationTarget: {
              ...state.navigationTarget,
              requestId: state.navigationRequestCount + 1,
              status: "pending",
            },
          }
        : {},
    );
  },

  completeNavigation: (requestId) => {
    set((state) =>
      state.navigationTarget?.requestId === requestId &&
      state.navigationTarget.status === "pending"
        ? { navigationTarget: { ...state.navigationTarget, status: "done" } }
        : {},
    );
  },

  clearNavigation: () => {
    set({ requestedDeepLink: null, navigationTarget: null, navigationError: null });
  },

  setNavigationError: (error) => {
    set({ navigationError: error });
  },
}));

// Whatever opens a conversation (a click, a link, opening an archive), its messages are
// read if they haven't been. A conversation that failed waits to be chosen again.
useMessageStore.subscribe((state) => {
  const id = state.selectedConversationId;
  if (!id || state.conversationError?.conversationId === id) return;
  if (state.conversations.find((c) => c.id === id)?.pending) void state.loadConversation(id);
});

export const useConversations = () =>
  useMessageStore((state) => state.conversations);
export const useSelectedConversationId = () =>
  useMessageStore((state) => state.selectedConversationId);
export const useExportData = () => useMessageStore((state) => state.exportData);
export const useSelectConversation = () =>
  useMessageStore((state) => state.selectConversation);

// Lets the browser tests (e2e/) inspect the loaded export. Development server only:
// import.meta.env.DEV is false in production builds, which drop this.
if (import.meta.env.DEV && typeof window !== "undefined") {
  (window as Window & { __CHATLENS_STORE__?: typeof useMessageStore }).__CHATLENS_STORE__ =
    useMessageStore;
}

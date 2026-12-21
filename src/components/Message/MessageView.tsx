import { Stack, Text, Box, Alert, Button, Center, Group, Loader, Paper } from "@mantine/core";
import { IconInfoCircle } from "@tabler/icons-react";
import {
  useRef,
  useMemo,
  useState,
  useCallback,
  useEffect,
  useLayoutEffect,
} from "react";
import { useMessageStore, useExportData } from "../../store/messageStore";
import { useMediaFiles } from "../../hooks/useMediaFiles";
import { MessageHeader } from "./MessageHeader";
import { conversationAvatarKey, personAvatarKey } from "../../look/avatarKeys";
import {
  MessageList,
  type DeepLinkHighlight,
  type MessageScrollRequest,
} from "./MessageList";
import { MessageSearch } from "./MessageSearch";
import {
  getProcessingKey,
  useMessageProcessing,
} from "../../hooks/useMessageProcessing";
import {
  useMessageScroll,
  type NavigationScrollLock,
} from "../../hooks/useMessageScroll";
import { useSource } from "../../hooks/useSource";
import { MediaViewer } from "./MediaViewer";
import { useMediaGallery } from "../../hooks/useMediaGallery";
import type { MediaItem } from "../../types/messages";
import {
  findMatchingMessageIndices,
  filterMessages,
} from "../../utils/messageSearch";
import {
  getCoverIndex,
  getRequiredMessageCount,
  resolveDisplayedMessage,
} from "../../utils/messageLocator";
import { buildDeepLinkUrl } from "../../utils/deepLink";
import { copyText } from "../../utils/clipboard";
import { navigateTo } from "../../hooks/useDeepLinkNavigation";
import type { ProcessedMessage } from "../../types/messages";
import { useLook } from "../../look";

const NO_MESSAGES: ProcessedMessage[] = [];

const EMPTY_STATE_STYLE: React.CSSProperties = {
  backgroundColor:
    "light-dark(var(--mantine-color-gray-0), var(--mantine-color-dark-8))",
};


export function MessageView() {
  const {
    getSelectedConversation,
    toggleRoleSwap,
    isRoleSwapped,
    cacheProcessedMessages,
    getProcessedMessages,
  } = useMessageStore();
  const exportData = useExportData();
  const conversationError = useMessageStore((state) => state.conversationError);
  const selectConversation = useMessageStore((state) => state.selectConversation);
  const mediaFiles = useMediaFiles();
  const source = useSource();
  const look = useLook();
  const conversation = getSelectedConversation();
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const swapped = conversation ? isRoleSwapped(conversation.id) : false;
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [mediaGalleryOpened, setMediaGalleryOpened] = useState(false);
  const [currentMediaId, setCurrentMediaId] = useState<string>("");
  /**
   * The search, with the view (conversation and perspective) it was typed in. It only
   * counts in that view: on the render where another conversation is first shown, the
   * old search is already not this one's, so nothing reacts to it (such as loading the
   * whole of a conversation nobody searched).
   */
  const viewKey = conversation ? getProcessingKey(conversation.id, swapped) : "";
  const [searchState, setSearchState] = useState({ query: "", viewKey: "" });
  const searchQuery = searchState.viewKey === viewKey ? searchState.query : "";
  const setSearchQuery = useCallback(
    (query: string) => setSearchState({ query, viewKey }),
    [viewKey],
  );
  const clearSearch = useCallback(
    () => setSearchState((state) => (state.query ? { ...state, query: "" } : state)),
    [],
  );
  const [currentMatchIndex, setCurrentMatchIndex] = useState(0);
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [isLoadingAll, setIsLoadingAll] = useState(false);
  const [dismissedNoticeRequestId, setDismissedNoticeRequestId] = useState<
    number | null
  >(null);
  const navigationTarget = useMessageStore((state) => state.navigationTarget);
  const completeNavigation = useMessageStore((state) => state.completeNavigation);
  const renavigate = useMessageStore((state) => state.renavigate);
  const navigationLockRef = useRef<NavigationScrollLock>({
    active: false,
    generation: 0,
  });

  // Deep-link target in the open conversation, if any
  const activeTarget =
    conversation && navigationTarget?.conversationId === conversation.id
      ? navigationTarget
      : null;
  const pendingRequestId =
    activeTarget?.status === "pending" ? activeTarget.requestId : null;

  const userDisplayName = useMemo(() => {
    if (!exportData?.ownerId) return "You";
    return (
      exportData.people?.[exportData.ownerId]?.name ||
      source.displayName(exportData.ownerId) ||
      "You"
    );
  }, [exportData?.ownerId, exportData?.people, source]);

  const conversationDisplayName = useMemo(() => {
    if (!conversation?.id) return "";
    return (
      source.displayName(conversation.title) ||
      source.displayName(conversation.id) ||
      conversation.id
    );
  }, [conversation?.title, conversation?.id, source]);

  const headerTitle = useMemo(
    () => (swapped ? userDisplayName : conversationDisplayName),
    [swapped, userDisplayName, conversationDisplayName],
  );

  const {
    processedMessages,
    processedKey,
    processedRawCount,
    loadedMessageCount,
    setLoadedMessageCount,
  } = useMessageProcessing({
      conversation,
      exportData,
      mediaFiles,
      swapped,
      getProcessedMessages,
      cacheProcessedMessages,
    });

  useMessageScroll({
    scrollContainerRef,
    conversation,
    loadedMessageCount,
    isLoadingMore,
    swapped,
    setLoadedMessageCount,
    setIsLoadingMore,
    navigationLockRef,
  });

  // Layout effects run before the passive scroll effects of the same commit, so the
  // auto-scroll-to-bottom and load-more logic already see an active navigation.
  useLayoutEffect(() => {
    navigationLockRef.current.active = pendingRequestId !== null;
    if (pendingRequestId !== null) {
      navigationLockRef.current.generation = pendingRequestId;
    }
  }, [pendingRequestId]);

  const handleRoleSwap = () => {
    if (conversation) {
      toggleRoleSwap(conversation.id);
      // Stay on the linked message instead of jumping to the bottom
      if (activeTarget) renavigate();
    }
  };

  const { mediaItems, isLoading: isLoadingGallery } = useMediaGallery(
    mediaGalleryOpened,
  );

  useEffect(() => {
    setMediaGalleryOpened(false);
    setCurrentMediaId("");
    clearSearch();
    setCurrentMatchIndex(0);
    setIsSearchOpen(false);
    setIsLoadingAll(false);
  }, [conversation?.id, swapped, clearSearch]);

  /**
   * Deep link step 1: make sure the processed range includes the target (plus context)
   * and clear any search filter that could hide it. Runs after the reset effects above,
   * so it wins over the reset to the initial message count when the conversation changes.
   * A record shown on an older message (a Viber edit record) needs that message loaded.
   */
  const targetRawIndex = activeTarget?.rawIndex;
  const targetCoverIndex = useMemo(
    () =>
      targetRawIndex === undefined || !conversation
        ? undefined
        : getCoverIndex(conversation.messages, targetRawIndex, source.shownWith),
    [targetRawIndex, conversation, source],
  );
  useEffect(() => {
    if (pendingRequestId === null || targetCoverIndex === undefined || !conversation) {
      return;
    }
    const required = getRequiredMessageCount(
      targetCoverIndex,
      conversation.messages.length,
    );
    setLoadedMessageCount((prev) => Math.max(prev, required));
    clearSearch();
    setCurrentMatchIndex(0);
  }, [pendingRequestId, targetCoverIndex, conversation, setLoadedMessageCount, clearSearch]);

  // Deep link step 2: find the displayed bubble that represents the original message
  const isProcessedForView =
    conversation !== null &&
    processedKey === getProcessingKey(conversation.id, swapped);
  const targetResolution = useMemo(() => {
    if (!activeTarget || !conversation || !isProcessedForView) return null;
    return resolveDisplayedMessage(
      conversation.messages,
      activeTarget.rawIndex,
      processedMessages,
      processedRawCount,
      source.typeOf,
      targetCoverIndex,
    );
  }, [
    activeTarget,
    conversation,
    isProcessedForView,
    processedMessages,
    processedRawCount,
    source,
    targetCoverIndex,
  ]);

  const targetDisplayId =
    targetResolution && targetResolution.status !== "loading"
      ? targetResolution.displayId
      : null;

  // Deep link step 3: the message list scrolls to the bubble and reports completion
  const scrollRequest = useMemo<MessageScrollRequest | null>(
    () =>
      pendingRequestId !== null && targetDisplayId !== null
        ? { requestId: pendingRequestId, messageId: targetDisplayId }
        : null,
    [pendingRequestId, targetDisplayId],
  );

  const deepLinkHighlight = useMemo<DeepLinkHighlight | null>(
    () =>
      activeTarget && targetDisplayId !== null
        ? {
            requestId: activeTarget.requestId,
            messageId: targetDisplayId,
            approximate: targetResolution?.status === "hidden",
            settled: activeTarget.status === "done",
          }
        : null,
    [activeTarget, targetDisplayId, targetResolution?.status],
  );

  // Nothing displayed to scroll to: finish so normal scrolling resumes
  const hasNothingToShow =
    targetResolution?.status === "hidden" && targetResolution.displayId === null;
  useEffect(() => {
    if (pendingRequestId !== null && hasNothingToShow) {
      completeNavigation(pendingRequestId);
    }
  }, [pendingRequestId, hasNothingToShow, completeNavigation]);

  const navigationNotice = useMemo(() => {
    if (!activeTarget || dismissedNoticeRequestId === activeTarget.requestId) {
      return null;
    }
    if (targetResolution?.status === "merged") {
      return "The linked message is part of a translation pair. ChatLens shows the pair as one message, which is highlighted.";
    }
    if (targetResolution?.status === "hidden") {
      return targetResolution.displayId
        ? `The linked message (type "${targetResolution.messageType}") is not displayed by ChatLens. The nearest displayed message is highlighted with a dashed outline instead.`
        : `The linked message (type "${targetResolution.messageType}") is not displayed by ChatLens.`;
    }
    return null;
  }, [activeTarget, targetResolution, dismissedNoticeRequestId]);

  const conversationId = conversation?.id;
  const handleCopyMessageLink = useCallback(
    (messageId: string) =>
      conversationId
        ? copyText(buildDeepLinkUrl({ conversationId, messageId }))
        : Promise.resolve(false),
    [conversationId],
  );

  /**
   * A search covers the whole conversation, not only the messages loaded so far (the
   * newest ones, and more as the user scrolls up): searching loads the rest first.
   */
  const isSearching = searchQuery.trim() !== "";
  const totalMessages = conversation?.messages.length ?? 0;
  useEffect(() => {
    if (isSearching && totalMessages > 0) {
      setLoadedMessageCount((prev) => Math.max(prev, totalMessages));
    }
  }, [isSearching, totalMessages, setLoadedMessageCount]);
  // Until all of it is processed, "nothing found" would only mean "not found yet"
  const isSearchPending =
    isSearching && (!isProcessedForView || processedRawCount < totalMessages);

  /**
   * From a search result to the message where it is in the conversation: the same
   * navigation a link to the message uses, which clears the search, scrolls to the
   * message among its neighbours and highlights it. Recorded in the URL and in browser
   * history like any other navigation, so Back returns to where the user was.
   */
  const handleGoToOriginal = useCallback(
    (messageId: string) => {
      if (!conversationId) return;
      setIsSearchOpen(false);
      navigateTo({ conversationId, messageId });
    },
    [conversationId],
  );

  const matchingIndices = useMemo(() => {
    if (!searchQuery.trim()) return [];
    return findMatchingMessageIndices(processedMessages, searchQuery);
  }, [processedMessages, searchQuery]);

  const highlightedMessageIndex = useMemo(() => {
    if (matchingIndices.length === 0 || currentMatchIndex >= matchingIndices.length) {
      return undefined;
    }
    // The index in the original processedMessages array
    const originalIndex = matchingIndices[currentMatchIndex];
    if (originalIndex === undefined) return undefined;
    
    // Find the corresponding index in filtered messages
    // Since MessageList filters internally, we need to pass the index in the filtered array
    const filteredMessages = filterMessages(processedMessages, searchQuery);
    const targetMessage = processedMessages[originalIndex];
    return filteredMessages.findIndex((msg) => msg.id === targetMessage.id);
  }, [matchingIndices, currentMatchIndex, processedMessages, searchQuery]);

  const handleSearch = useCallback(
    (query: string) => {
      setSearchQuery(query);
      setCurrentMatchIndex(0);
    },
    [setSearchQuery],
  );

  const handleNavigateMatch = useCallback(
    (direction: "next" | "previous") => {
      if (matchingIndices.length === 0) return;

      setCurrentMatchIndex((prev) => {
        if (direction === "next") {
          return (prev + 1) % matchingIndices.length;
        }
        return prev === 0 ? matchingIndices.length - 1 : prev - 1;
      });
    },
    [matchingIndices.length],
  );

  useEffect(() => {
    if (
      highlightedMessageIndex !== undefined &&
      highlightedMessageIndex >= 0 &&
      scrollContainerRef.current
    ) {
      // Wait for next frame to ensure virtual items are rendered
      requestAnimationFrame(() => {
        const filteredMessages = filterMessages(processedMessages, searchQuery);
        if (highlightedMessageIndex >= filteredMessages.length) return;

        const targetMessage = filteredMessages[highlightedMessageIndex];
        const targetElement = document.querySelector(
          `[data-message-id="${targetMessage.id}"]`,
        );

        if (targetElement) {
          targetElement.scrollIntoView({ behavior: "smooth", block: "center" });
        }
      });
    }
  }, [highlightedMessageIndex, processedMessages, searchQuery]);

  useEffect(() => {
    if (
      mediaGalleryOpened &&
      !currentMediaId &&
      !isLoadingGallery &&
      mediaItems[0]
    ) {
      setCurrentMediaId(mediaItems[0].mediaId);
    }
  }, [mediaGalleryOpened, currentMediaId, mediaItems, isLoadingGallery]);

  const hasMedia = useMemo(() => {
    return processedMessages.some((msg) => msg.type === "media");
  }, [processedMessages]);

  const handleOpenMediaGallery = useCallback(() => {
    setMediaGalleryOpened(true);

    const firstMedia = processedMessages.find((msg) => msg.type === "media");
    if (firstMedia?.mediaUrl) {
      setCurrentMediaId(firstMedia.mediaUrl);
    }
  }, [processedMessages]);

  const handleCloseMediaGallery = useCallback(() => {
    setMediaGalleryOpened(false);
    setCurrentMediaId("");
  }, []);

  const handleMediaPrevious = useCallback(() => {
    const currentIndex = mediaItems.findIndex(
      (item: MediaItem) => item.mediaId === currentMediaId,
    );
    if (currentIndex > 0) {
      setCurrentMediaId(mediaItems[currentIndex - 1].mediaId);
    }
  }, [mediaItems, currentMediaId]);

  const handleMediaNext = useCallback(() => {
    const currentIndex = mediaItems.findIndex(
      (item: MediaItem) => item.mediaId === currentMediaId,
    );
    if (currentIndex < mediaItems.length - 1) {
      setCurrentMediaId(mediaItems[currentIndex + 1].mediaId);
    }
  }, [mediaItems, currentMediaId]);

  const handleNavigateToMediaIndex = useCallback(
    (index: number) => {
      if (mediaItems[index]) {
        setCurrentMediaId(mediaItems[index].mediaId);
      }
    },
    [mediaItems],
  );

  const currentMediaIndex = useMemo(() => {
    return mediaItems.findIndex(
      (item: MediaItem) => item.mediaId === currentMediaId,
    );
  }, [mediaItems, currentMediaId]);

  const hasPreviousMedia = currentMediaIndex > 0;
  const hasNextMedia = currentMediaIndex < mediaItems.length - 1;

  const hasMoreMessages = useMemo(() => {
    if (!conversation) return false;
    return loadedMessageCount < conversation.messages.length;
  }, [conversation, loadedMessageCount]);

  const handleLoadAll = useCallback(() => {
    if (!conversation || isLoadingAll || isLoadingMore) return;

    setIsLoadingAll(true);
    setIsLoadingMore(true);
    setLoadedMessageCount(conversation.messages.length);
  }, [conversation, isLoadingAll, isLoadingMore, setLoadedMessageCount]);

  useEffect(() => {
    if (isLoadingAll && conversation) {
      const totalMessages = conversation.messages.length;
      if (loadedMessageCount >= totalMessages) {
        setIsLoadingAll(false);
        setIsLoadingMore(false);
        // Scroll to top after messages are loaded
        requestAnimationFrame(() => {
          if (scrollContainerRef.current) {
            scrollContainerRef.current.scrollTop = 0;
          }
        });
      }
    }
  }, [isLoadingAll, loadedMessageCount, conversation]);

  if (!conversation) {
    return (
      <Stack
        align="center"
        justify="center"
        h="100%"
        style={EMPTY_STATE_STYLE}
      >
        <Stack align="center" gap="md">
          <Text size="xl" c="dimmed" fw={500}>
            💬
          </Text>
          <Text c="dimmed" ta="center">
            Select a conversation to view messages
          </Text>
        </Stack>
      </Stack>
    );
  }

  // A library archive reads a conversation's messages when it is opened
  if (conversation.pending) {
    return (
      <Stack align="center" justify="center" h="100%" style={EMPTY_STATE_STYLE} data-conversation-pending>
        {conversationError?.conversationId === conversation.id ? (
          <Alert color="red" variant="light" title="Couldn't read this conversation">
            <Stack gap="xs" align="flex-start">
              <Text size="sm">{conversationError.message}</Text>
              <Button
                size="xs"
                variant="light"
                color="red"
                onClick={() => selectConversation(conversation.id)}
              >
                Try again
              </Button>
            </Stack>
          </Alert>
        ) : (
          <Stack align="center" gap="md">
            <Loader size="sm" />
            <Text c="dimmed" ta="center">
              Reading {conversation.pending.messageCount.toLocaleString()} messages…
            </Text>
          </Stack>
        )}
      </Stack>
    );
  }

  return (
    <Stack gap={0} h="100%">
      <MessageHeader
        title={headerTitle}
        // Name, number and picture are all the same person's: the owner's when the roles
        // are swapped, else the other person's (or the chat's own picture for a group)
        subtitle={
          (swapped
            ? exportData?.people?.[exportData.ownerId]
            : conversation.contactId
              ? exportData?.people?.[conversation.contactId]
              : undefined
          )?.number
        }
        avatarId={
          swapped && exportData
            ? personAvatarKey(exportData, exportData.ownerId)
            : conversationAvatarKey(exportData, conversation)
        }
        swapped={swapped}
        onRoleSwap={handleRoleSwap}
        onMediaGallery={handleOpenMediaGallery}
        hasMedia={hasMedia}
        onSearchToggle={() => setIsSearchOpen((prev) => !prev)}
        isSearchOpen={isSearchOpen}
        onLoadAll={handleLoadAll}
        hasMoreMessages={hasMoreMessages}
        isLoadingAll={isLoadingAll}
      />

      <MessageSearch
        opened={isSearchOpen}
        query={searchQuery}
        onSearch={handleSearch}
        onNavigate={handleNavigateMatch}
        currentMatchIndex={currentMatchIndex}
        totalMatches={matchingIndices.length}
        hasMatches={matchingIndices.length > 0}
      />

      {mediaGalleryOpened && (
        <MediaViewer
          opened={mediaGalleryOpened}
          onClose={handleCloseMediaGallery}
          mediaId={currentMediaId || mediaItems[0]?.mediaId || ""}
          onPrevious={hasPreviousMedia ? handleMediaPrevious : undefined}
          onNext={hasNextMedia ? handleMediaNext : undefined}
          onNavigateToIndex={
            mediaItems.length > 1 ? handleNavigateToMediaIndex : undefined
          }
          hasPrevious={hasPreviousMedia}
          hasNext={hasNextMedia}
          currentIndex={currentMediaIndex >= 0 ? currentMediaIndex : 0}
          totalMedia={mediaItems.length}
          mediaItems={mediaItems}
          isLoadingGallery={isLoadingGallery}
        />
      )}

      {navigationNotice && activeTarget && (
        <Alert
          icon={<IconInfoCircle size={16} />}
          color="yellow"
          variant="light"
          radius={0}
          withCloseButton
          onClose={() => setDismissedNoticeRequestId(activeTarget.requestId)}
          style={{ flexShrink: 0 }}
        >
          {navigationNotice}
        </Alert>
      )}

      <Box
        ref={scrollContainerRef}
        data-message-scroll-container
        h="100%"
        style={{ overflow: "auto", position: "relative" }}
        bg={look.chatBackground}
      >
        {pendingRequestId !== null && (
          // Zero-height sticky wrapper: visible on top without shifting the rows
          <div style={{ position: "sticky", top: 0, height: 0, zIndex: 20 }}>
            <Center pt="sm">
              <Paper withBorder shadow="sm" radius="xl" px="md" py={4}>
                <Group gap="xs">
                  <Loader size="xs" />
                  <Text size="xs">Opening linked message…</Text>
                </Group>
              </Paper>
            </Center>
          </div>
        )}
        <MessageList
          // Only this view's messages. Just after another conversation is chosen (or the
          // roles are swapped) the processed messages are still the last view's, until
          // this one's are ready: showing them would put one conversation's messages
          // under another's name for a moment, and their different height shifts the
          // scroll position while the list is settling at the newest message
          messages={isProcessedForView ? processedMessages : NO_MESSAGES}
          isLoadingMore={isLoadingMore}
          isRoleSwapped={swapped}
          isGroup={conversation.kind === "group" || conversation.kind === "community"}
          userDisplayName={userDisplayName}
          scrollContainerRef={scrollContainerRef}
          searchQuery={searchQuery}
          isSearchPending={isSearchPending}
          highlightedMessageIndex={highlightedMessageIndex}
          scrollRequest={scrollRequest}
          onScrollRequestComplete={completeNavigation}
          deepLinkHighlight={deepLinkHighlight}
          onCopyMessageLink={handleCopyMessageLink}
          onGoToOriginal={handleGoToOriginal}
        />
      </Box>
    </Stack>
  );
}

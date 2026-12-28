import { Box, Button, Text, Divider, Center, Loader, Group, Stack } from "@mantine/core";
import { IconArrowRight } from "@tabler/icons-react";
import { SKYPE_CONTENT_INSET } from "../../look/skype";
import { useVirtualizer } from "@tanstack/react-virtual";
import { useCallback, useEffect, useMemo, useState } from "react";
import { MessageBubble } from "./MessageBubble";
import type { ProcessedMessage } from "../../types/messages";
import { filterMessages } from "../../utils/messageSearch";
import { buildVirtualRows } from "../../utils/virtualRows";
import { useLook } from "../../look";
import { SkypeDateRow } from "./SkypeDateRow";
import { FindingMark } from "./FindingMark";
import { useFindingMarks } from "../../hooks/useFindingMarks";
import { showsFindingsOf, useFindingsStore } from "../../store/findingsStore";
import {
  DEEP_LINK_HIGHLIGHT_DURATION,
  DEEP_LINK_MAX_SCROLL_FRAMES,
  DEEP_LINK_SETTLED_FRAMES,
} from "../../constants/deepLink";

/** Asks the list to bring a displayed message to the centre of the viewport. */
export interface MessageScrollRequest {
  requestId: number;
  messageId: string;
}

/**
 * The message a deep link points at. Highlighted for DEEP_LINK_HIGHLIGHT_DURATION once
 * navigation completes; after that it is still the target, but looks like any other.
 */
export interface DeepLinkHighlight {
  requestId: number;
  messageId: string;
  /** The linked message itself is not displayed; this is its nearest neighbour. */
  approximate: boolean;
  /** Navigation has finished scrolling; the highlight flashes once, then stays subtle. */
  settled: boolean;
}

interface MessageListProps {
  messages: ProcessedMessage[];
  isLoadingMore: boolean;
  isRoleSwapped: boolean;
  userDisplayName: string;
  scrollContainerRef: React.RefObject<HTMLDivElement>;
  searchQuery?: string;
  /** The search hasn't covered the whole conversation yet: older messages are still loading. */
  isSearchPending?: boolean;
  highlightedMessageIndex?: number;
  scrollRequest?: MessageScrollRequest | null;
  onScrollRequestComplete?: (requestId: number) => void;
  deepLinkHighlight?: DeepLinkHighlight | null;
  onCopyMessageLink?: (messageId: string) => Promise<boolean>;
  /**
   * Leaves the search and shows a found message where it is in the conversation, among
   * the messages around it. Each search result gets a "Go to original" button for it.
   */
  onGoToOriginal?: (messageId: string) => void;
  /** A group or community conversation. */
  isGroup?: boolean;
}

const DEEP_LINK_FLASH_ANIMATION = "chatlens-deeplink-flash";

export function MessageList({
  messages,
  isLoadingMore,
  isRoleSwapped,
  userDisplayName,
  scrollContainerRef,
  searchQuery = "",
  isSearchPending = false,
  highlightedMessageIndex,
  scrollRequest,
  onScrollRequestComplete,
  deepLinkHighlight,
  onCopyMessageLink,
  onGoToOriginal,
  isGroup = false,
}: MessageListProps) {
  const look = useLook();
  // Null while the marks are switched off: nothing below then adds anything to a row
  const findingMarks = useFindingMarks();
  // Whose messages are marked: as chosen in the Findings screen
  const findingsWhose = useFindingsStore((state) => state.whose);
  const [flashedRequestId, setFlashedRequestId] = useState<number | null>(null);
  const [fadedRequestId, setFadedRequestId] = useState<number | null>(null);

  /**
   * The highlight is there to show where the link led, not to stay: a while after the
   * scroll has finished it fades, and the row looks as it would without a link. Each
   * navigation (a new link, Back, Forward) highlights its target afresh.
   */
  const settledRequestId = deepLinkHighlight?.settled ? deepLinkHighlight.requestId : null;
  useEffect(() => {
    if (settledRequestId === null) return;
    const timer = window.setTimeout(
      () => setFadedRequestId(settledRequestId),
      DEEP_LINK_HIGHLIGHT_DURATION,
    );
    return () => window.clearTimeout(timer);
  }, [settledRequestId]);
  const isHighlightFaded =
    deepLinkHighlight != null && fadedRequestId === deepLinkHighlight.requestId;

  const filteredMessages = useMemo(() => {
    if (!searchQuery.trim()) return messages;
    return filterMessages(messages, searchQuery);
  }, [messages, searchQuery]);

  const { rows: virtualItems, rowIndexByMessageId } = useMemo(
    () => buildVirtualRows(filteredMessages),
    [filteredMessages],
  );

  const getItemKey = useCallback(
    (index: number) => virtualItems[index]?.key ?? index,
    [virtualItems],
  );

  const virtualizer = useVirtualizer({
    count: virtualItems.length,
    getScrollElement: () => scrollContainerRef.current,
    estimateSize: () => 100,
    overscan: 10,
    getItemKey,
  });

  const targetRowIndex = scrollRequest
    ? rowIndexByMessageId.get(scrollRequest.messageId)
    : undefined;
  const scrollRequestId = scrollRequest?.requestId;

  /**
   * Scrolls the target row to the centre of the viewport. Row heights are estimates
   * until rows render, so the target offset is recomputed every frame and the scroll is
   * corrected until the row is rendered and its position has been stable for a few frames.
   */
  useEffect(() => {
    if (scrollRequestId === undefined || targetRowIndex === undefined) return;

    let frame = 0;
    let settledFrames = 0;
    let rafId = 0;

    const step = () => {
      const scrollElement = scrollContainerRef.current;
      if (!scrollElement) return;
      frame++;

      const desiredOffset = virtualizer.getOffsetForIndex(targetRowIndex, "center")?.[0];
      const isRendered = Boolean(
        scrollElement.querySelector(`[data-index="${targetRowIndex}"]`),
      );

      if (
        desiredOffset !== undefined &&
        isRendered &&
        Math.abs(scrollElement.scrollTop - desiredOffset) <= 1
      ) {
        settledFrames++;
      } else {
        settledFrames = 0;
        if (desiredOffset !== undefined) {
          virtualizer.scrollToOffset(desiredOffset);
        }
      }

      if (
        settledFrames >= DEEP_LINK_SETTLED_FRAMES ||
        frame >= DEEP_LINK_MAX_SCROLL_FRAMES
      ) {
        onScrollRequestComplete?.(scrollRequestId);
        return;
      }
      rafId = requestAnimationFrame(step);
    };

    virtualizer.scrollToIndex(targetRowIndex, { align: "center" });
    rafId = requestAnimationFrame(step);
    return () => cancelAnimationFrame(rafId);
  }, [
    scrollRequestId,
    targetRowIndex,
    virtualizer,
    scrollContainerRef,
    onScrollRequestComplete,
  ]);

  if (messages.length === 0) {
    return (
      <Center h="100%">
        <Stack align="center" gap="md">
          <Loader size="lg" />
          <Text c="dimmed">Loading messages...</Text>
        </Stack>
      </Center>
    );
  }

  if (searchQuery.trim() && filteredMessages.length === 0) {
    if (isSearchPending) {
      return (
        <Center h="100%" data-search-pending>
          <Group gap="xs">
            <Loader size="xs" />
            <Text c="dimmed">Searching the whole conversation…</Text>
          </Group>
        </Center>
      );
    }
    return (
      <Center h="100%">
        <Text c="dimmed">No messages found matching &quot;{searchQuery}&quot;</Text>
      </Center>
    );
  }

  return (
    <>
      {isLoadingMore && (
        <Center
          p="xs"
          style={{
            position: "sticky",
            top: 0,
            zIndex: 10,
          }}
          bg="light-dark(var(--mantine-color-gray-0), var(--mantine-color-dark-7))"
        >
          <Group gap="xs">
            <Loader size="xs" />
            <Text size="xs" c="dimmed">
              Loading older messages...
            </Text>
          </Group>
        </Center>
      )}

      <div
        style={{
          height: `${virtualizer.getTotalSize() + 24}px`,
          width: "100%",
          position: "relative",
        }}
      >
        {virtualizer.getVirtualItems().map((virtualRow) => {
          const item = virtualItems[virtualRow.index];
          const isDate = item.type === "date";
          const message = item.content as ProcessedMessage;
          // While searching, every message row is a result
          const isSearchResult = !isDate && searchQuery.trim() !== "";
          const isCentred =
            !isDate && (message.type === "system" || message.type === "call" || message.type === "notice");
          const isDeepLinkTarget =
            !isDate && deepLinkHighlight?.messageId === message.id;
          // Its findings, when there are marks and its sender's are among those shown
          const marked =
            (!isDate && showsFindingsOf(findingsWhose, message.isOwner) && findingMarks?.[message.id]) || undefined;
          const isHighlighted = isDeepLinkTarget && !isHighlightFaded;
          const isFlashing =
            isHighlighted &&
            deepLinkHighlight.settled &&
            flashedRequestId !== deepLinkHighlight.requestId;

          return (
            <div
              key={virtualRow.key}
              data-index={virtualRow.index}
              data-message-index={item.type === "message" ? item.messageIndex : undefined}
              ref={virtualizer.measureElement}
              style={{
                position: "absolute",
                top: `${virtualRow.start}px`,
                left: 0,
                width: "100%",
              }}
            >
              {isDate ? (
                look.id === "skype" ? (
                  <SkypeDateRow
                    label={item.content as string}
                    timestamp={
                      (virtualItems[virtualRow.index + 1]?.content as ProcessedMessage | undefined)
                        ?.timestamp
                    }
                  />
                ) : look.datePill ? (
                  <Box py={14} px={12} ta="center" data-date-row>
                    <Text
                      component="span"
                      size="xs"
                      fw={600}
                      c="dimmed"
                      px={14}
                      py={4}
                      style={{
                        display: "inline-block",
                        borderRadius: 999,
                        background: "light-dark(rgba(0, 0, 0, 0.06), rgba(255, 255, 255, 0.08))",
                      }}
                    >
                      {item.content as string}
                    </Text>
                  </Box>
                ) : (
                  <Box py={24} px={12}>
                    <Divider
                      label={
                        <Text size="xs" fw={600} c="dimmed">
                          {item.content as string}
                        </Text>
                      }
                      labelPosition="center"
                    />
                  </Box>
                )
              ) : (
                <div
                  data-message-id={message.id}
                  data-deeplink-target={isDeepLinkTarget || undefined}
                  // The scroll to it has finished: until then the list keeps correcting
                  // its position, and would undo any other scroll
                  data-deeplink-settled={(isDeepLinkTarget && deepLinkHighlight.settled) || undefined}
                  // Its highlight has faded: it looks like any other row
                  data-deeplink-faded={(isDeepLinkTarget && isHighlightFaded) || undefined}
                  className={[
                    "chatlens-message-row",
                    isHighlighted && "chatlens-deeplink-target",
                    isHighlighted &&
                      deepLinkHighlight.approximate &&
                      "chatlens-deeplink-approximate",
                    isFlashing && "chatlens-deeplink-flash",
                    isDeepLinkTarget && isHighlightFaded && "chatlens-deeplink-faded",
                    // Only a marked row, and only while marks are on (styles/findingMarks.css)
                    marked && "chatlens-has-finding",
                  ]
                    .filter(Boolean)
                    .join(" ")}
                  onAnimationEnd={
                    isFlashing
                      ? (event) => {
                          if (event.animationName === DEEP_LINK_FLASH_ANIMATION) {
                            setFlashedRequestId(deepLinkHighlight.requestId);
                          }
                        }
                      : undefined
                  }
                >
                  <MessageBubble
                    message={message}
                    showSender={item.showSender}
                    showTimestamp={item.showTimestamp}
                    isRoleSwapped={isRoleSwapped}
                    userDisplayName={userDisplayName}
                    searchQuery={searchQuery}
                    isHighlighted={
                      item.messageIndex !== undefined &&
                      item.messageIndex === highlightedMessageIndex
                    }
                    isGroup={isGroup}
                    onCopyLink={onCopyMessageLink}
                  />
                  {marked && (
                    <FindingMark findings={marked} bubbleOnRight={!isCentred && message.isOwner} />
                  )}
                  {isSearchResult && onGoToOriginal && (
                    // Under the result, on the side its bubble is on
                    <Box
                      pb={8}
                      style={{
                        display: "flex",
                        justifyContent: isCentred ? "center" : message.isOwner ? "flex-end" : "flex-start",
                        paddingLeft: isCentred || message.isOwner ? 16 : look.id === "skype" ? SKYPE_CONTENT_INSET : 16,
                        paddingRight: 16,
                      }}
                    >
                      <Button
                        size="compact-xs"
                        variant="subtle"
                        data-go-to-original
                        rightSection={<IconArrowRight size={12} />}
                        onClick={() => onGoToOriginal(message.id)}
                      >
                        Go to original
                      </Button>
                    </Box>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </>
  );
}

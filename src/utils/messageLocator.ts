import type { ChatConversation, SourceMessage } from "../model/chat";
import type { ProcessedMessage } from "../types/messages";
import type { DeepLinkTarget } from "./deepLink";
import { DEEP_LINK_CONTEXT_MESSAGES } from "../constants/deepLink";

/**
 * Finds the position of an original message in `ChatConversation.messages`.
 * Matching is exact on `SourceMessage.id`; returns -1 when the message is not in the conversation.
 */
export function findRawMessageIndex(messages: SourceMessage[], messageId: string): number {
  return messages.findIndex((message) => message.id === messageId);
}

/**
 * Whether a loaded export can show the link: the conversation exists and, if the link
 * names a message, that message is in it. A different export of the same conversation
 * (e.g. an older one) may lack the message.
 */
export function canShowDeepLink(
  conversations: ChatConversation[],
  target: DeepLinkTarget,
): boolean {
  const conversation = conversations.find((c) => c.id === target.conversationId);
  if (!conversation) return false;
  return (
    target.messageId === null ||
    findRawMessageIndex(conversation.messages, target.messageId) !== -1
  );
}

/**
 * The furthest raw index that must be processed for the message at `rawIndex` to be
 * shown: its own, or that of the older message it is shown as part of (a Viber edit
 * record is shown on the message it edits; see SourceAdapter.shownWith).
 */
export function getCoverIndex(
  messages: SourceMessage[],
  rawIndex: number,
  shownWith?: (messages: SourceMessage[], messageId: string) => string | undefined,
): number {
  const target = messages[rawIndex];
  const shownWithId = target && shownWith?.(messages, target.id);
  if (shownWithId === undefined) return rawIndex;
  return Math.max(rawIndex, findRawMessageIndex(messages, shownWithId));
}

/**
 * Number of raw messages that must be processed so the message at `rawIndex`
 * is included, plus some older messages for context above it.
 * The list is processed from index 0, so this is a prefix length.
 */
export function getRequiredMessageCount(
  rawIndex: number,
  totalMessages: number,
  context: number = DEEP_LINK_CONTEXT_MESSAGES,
): number {
  return Math.min(totalMessages, rawIndex + 1 + context);
}

const displayedIdCache = new WeakMap<ProcessedMessage[], Map<string, string>>();

/**
 * Maps every original message ID represented in the processed list to the ID of the
 * bubble that displays it. Merged messages (translation pairs) map to their bubble.
 */
export function getDisplayedIdMap(processed: ProcessedMessage[]): Map<string, string> {
  const cached = displayedIdCache.get(processed);
  if (cached) return cached;

  const map = new Map<string, string>();
  for (const message of processed) {
    if (!map.has(message.id)) map.set(message.id, message.id);
    for (const mergedId of message.mergedIds ?? []) {
      if (!map.has(mergedId)) map.set(mergedId, message.id);
    }
  }
  displayedIdCache.set(processed, map);
  return map;
}

export type DisplayedMessageResolution =
  /** The processed list does not cover the target yet. */
  | { status: "loading" }
  /** The target is displayed as its own bubble. */
  | { status: "exact"; displayId: string }
  /** The target was folded into another bubble (e.g. a translation pair). */
  | { status: "merged"; displayId: string }
  /**
   * The message processor does not display the target (e.g. album placeholders).
   * `displayId` is the nearest displayed message, or null if there is none.
   */
  | { status: "hidden"; displayId: string | null; messageType: string };

/**
 * Resolves which displayed bubble represents the original message at `rawIndex`.
 *
 * @param rawMessages - `ChatConversation.messages`
 * @param rawIndex - index of the requested message in `rawMessages`
 * @param processed - processed messages produced from the first `processedRawCount` raw messages
 * @param processedRawCount - how many raw messages `processed` covers
 * @param typeOf - names the kind of a raw message (SourceAdapter.typeOf), reported for
 *   messages that are not displayed
 * @param coverIndex - the furthest raw index the target needs processed (getCoverIndex);
 *   until it is, the target is still loading
 */
export function resolveDisplayedMessage(
  rawMessages: SourceMessage[],
  rawIndex: number,
  processed: ProcessedMessage[],
  processedRawCount: number,
  typeOf: (message: SourceMessage) => string,
  coverIndex: number = rawIndex,
): DisplayedMessageResolution {
  const target = rawMessages[rawIndex];
  if (!target || processedRawCount <= Math.max(rawIndex, coverIndex)) {
    return { status: "loading" };
  }

  const displayedIds = getDisplayedIdMap(processed);
  const displayId = displayedIds.get(target.id);
  if (displayId !== undefined) {
    return displayId === target.id
      ? { status: "exact", displayId }
      : { status: "merged", displayId };
  }

  // Not displayed: fall back to the closest displayed neighbour, and say so.
  const limit = Math.min(processedRawCount, rawMessages.length);
  for (let distance = 1; distance < limit; distance++) {
    for (const index of [rawIndex - distance, rawIndex + distance]) {
      if (index < 0 || index >= limit) continue;
      const neighbourId = displayedIds.get(rawMessages[index].id);
      if (neighbourId !== undefined) {
        return { status: "hidden", displayId: neighbourId, messageType: typeOf(target) };
      }
    }
  }

  return { status: "hidden", displayId: null, messageType: typeOf(target) };
}

import type { Reaction } from "../model/chat";
import type { ProcessedMessage } from "../types/messages";

/**
 * The reactions to a message that stands for several records (a translation pair, a
 * Viber message with its edit records): each record's reactions are reactions to the
 * message, so they are added up by emoji, most given first. A single record's are kept
 * as they are.
 */
function combine(found: Reaction[][]): Reaction[] | undefined {
  if (found.length <= 1) return found[0];
  const total = new Map<string, number>();
  for (const reactions of found) {
    for (const { emoji, count } of reactions) total.set(emoji, (total.get(emoji) ?? 0) + count);
  }
  return [...total.entries()]
    .map(([emoji, count]) => ({ emoji, count }))
    .sort((a, b) => b.count - a.count);
}

/**
 * The messages with their reactions attached. `reactions` is keyed by original message
 * ID (ChatConversation.reactions); a message that stands for several records takes the
 * reactions of all of them. Messages without any are returned as they are.
 */
export function withReactions(
  messages: ProcessedMessage[],
  reactions: Record<string, Reaction[]>,
): ProcessedMessage[] {
  return messages.map((message) => {
    const found = combine(
      [message.id, ...(message.mergedIds ?? [])]
        .map((id) => reactions[id])
        .filter((list): list is Reaction[] => !!list?.length),
    );
    return found ? { ...message, reactions: found } : message;
  });
}

import type { Reaction } from "../model/chat";
import type { ProcessedMessage } from "../types/messages";

/**
 * The messages with their reactions attached. `reactions` is keyed by original message
 * ID (ChatConversation.reactions). A message that stands for several records (a
 * translation pair, a Viber message with its edit records) takes its own reactions, or,
 * when it has none, those of the first of its other records that has any. They aren't
 * added up: an edit record may be a copy of the message, reactions included, and adding
 * them would count one reaction more than once. Messages without any are returned as
 * they are.
 */
export function withReactions(
  messages: ProcessedMessage[],
  reactions: Record<string, Reaction[]>,
): ProcessedMessage[] {
  return messages.map((message) => {
    const found =
      reactions[message.id] ?? message.mergedIds?.map((id) => reactions[id]).find(Boolean);
    return found ? { ...message, reactions: found } : message;
  });
}

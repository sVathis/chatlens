import { useMessageStore } from "../store/messageStore";

/**
 * What makes a quote a button that scrolls to the quoted message (on click, Enter or
 * Space), when that message is in the conversation; nothing when it isn't.
 */
export function useQuoteJump(messageId: string | undefined) {
  const conversationId = useMessageStore((state) => state.selectedConversationId);
  if (!messageId || !conversationId) return {};
  const jump = () =>
    useMessageStore.getState().requestNavigation({ conversationId, messageId });
  return {
    role: "button",
    tabIndex: 0,
    "aria-label": "Go to the quoted message",
    onClick: jump,
    onKeyDown: (event: React.KeyboardEvent) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        jump();
      }
    },
  } as const;
}

import type { ChatConversation, ChatExport } from "../model/chat";
import { useExportData } from "../store/messageStore";

/**
 * Where a person's chosen picture is kept: the key the export gives them, else their ID.
 * Keys of people and of conversations never collide (see the sources' loaders).
 */
export function personAvatarKey(data: ChatExport | null | undefined, personId: string): string {
  return data?.people?.[personId]?.avatarKey ?? personId;
}

/** A chat's picture: the other person's in a chat with one person, else the chat's own. */
export function conversationAvatarKey(
  data: ChatExport | null | undefined,
  conversation: ChatConversation,
): string {
  if (conversation.contactId) return personAvatarKey(data, conversation.contactId);
  return conversation.avatarKey ?? conversation.id;
}

/** personAvatarKey for the loaded export. */
export function usePersonAvatarKey(personId: string): string {
  return personAvatarKey(useExportData(), personId);
}

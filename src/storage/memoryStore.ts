import type { ChatConversation, ChatExport } from "../model/chat";
import { getSource } from "../sources";
import { browserAvatars } from "./browserAvatars";
import {
  MEMORY_ARCHIVE_PREFIX,
  type ArchiveFilter,
  type ArchiveStore,
  type ArchiveSummary,
  type ConversationContents,
  type ConversationSummary,
  type OpenedArchive,
} from "./types";

interface Held {
  summary: ArchiveSummary;
  data: ChatExport;
  /** Made on first use: a preview can mean reading a conversation's messages. */
  conversations?: ConversationSummary[];
}

/**
 * Uploaded exports, held only as long as the page is open: nothing is written anywhere.
 * This is ChatLens without a server (GitHub Pages, the dev server, the tests).
 */
export class MemoryArchiveStore implements ArchiveStore {
  readonly kind = "memory";
  readonly avatars = browserAvatars;

  private archives = new Map<string, Held>();
  private added = 0;

  /** Holds an uploaded export, as it is: the same objects are handed back later. */
  add(data: ChatExport): ArchiveSummary {
    const summary: ArchiveSummary = {
      id: `${MEMORY_ARCHIVE_PREFIX}${++this.added}`,
      source: data.source,
      ownerId: data.ownerId,
      exportedAt: data.exportedAt,
    };
    this.archives.set(summary.id, { summary, data });
    return summary;
  }

  /** Lets go of an export. Removing one that isn't held does nothing. */
  remove(archiveId: string): void {
    this.archives.delete(archiveId);
  }

  /** An upload that is no longer shown is not kept. */
  release(archiveId: string): void {
    this.remove(archiveId);
  }

  private held(archiveId: string): Held {
    const held = this.archives.get(archiveId);
    if (!held) throw new Error(`Archive "${archiveId}" is not loaded.`);
    return held;
  }

  // The read methods are async, and report a missing archive by rejecting, because that
  // is how a backend that has to ask a server behaves

  async listArchives(filter?: ArchiveFilter): Promise<ArchiveSummary[]> {
    const { conversationId, messageId } = filter ?? {};
    const has = (held: Held) => {
      if (conversationId === undefined) return true;
      const conversation = held.data.conversations.find((c) => c.id === conversationId);
      if (!conversation) return false;
      return messageId === undefined || conversation.messages.some((m) => m.id === messageId);
    };
    return [...this.archives.values()].filter(has).map((held) => held.summary);
  }

  async openArchive(archiveId: string): Promise<OpenedArchive> {
    const held = this.held(archiveId);
    held.conversations ??= held.data.conversations.map((conversation) =>
      summarize(conversation, held.data),
    );
    return {
      archive: held.summary,
      people: held.data.people ?? {},
      conversations: held.conversations,
    };
  }

  async loadConversation(archiveId: string, conversationId: string): Promise<ConversationContents> {
    const conversation = this.held(archiveId).data.conversations.find(
      (c) => c.id === conversationId,
    );
    if (!conversation) {
      throw new Error(`Conversation "${conversationId}" is not in archive "${archiveId}".`);
    }
    return conversation.reactions
      ? { messages: conversation.messages, reactions: conversation.reactions }
      : { messages: conversation.messages };
  }

  media(archiveId: string) {
    return this.archives.get(archiveId)?.data.mediaFiles;
  }
}

function summarize(conversation: ChatConversation, data: ChatExport): ConversationSummary {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- left out of the summary
  const { messages, reactions, pending, ...rest } = conversation;
  return {
    ...rest,
    messageCount: messages.length,
    preview: getSource(data.source).preview(messages, data.ownerId),
  };
}

import type { ChatConversation, Reaction } from "../../model/chat";
import { mediaKey } from "./load";
import type { ViberMsg } from "./types";

/**
 * Merging a newer Viber export into what an archive already has of the same account.
 * Viber can only export what is still on the PC, so a later export may lack messages an
 * earlier one had: those are kept. Everything here is plain data in, plain data out; the
 * server library decides what to store.
 */

/** Two exports' times for one message may differ by this much and still be the same message. */
export const TIMESTAMP_TOLERANCE_MS = 5000;
/** More than this share of the messages both exports have, with different times, refuses the merge. */
export const MAX_MISMATCH_SHARE = 0.01;

export interface TimestampCheck {
  /** Messages both have, by chat ID and message ID. */
  overlapping: number;
  /** Of those, the ones whose times disagree. */
  mismatched: number;
  /** Whether the two can be the same account's history. */
  safe: boolean;
}

/**
 * Whether the same IDs mean the same messages in both. Viber's IDs are row numbers in its
 * database: if the database was rebuilt, the numbers start again and an ID names another
 * message, so merging by ID would put messages in the wrong place. A message's time
 * doesn't change, so times that disagree give a rebuilt database away.
 */
export function checkTimestamps(
  existing: (conversationId: string) => ViberMsg[] | undefined,
  incoming: ChatConversation[],
): TimestampCheck {
  let overlapping = 0;
  let mismatched = 0;
  for (const conversation of incoming) {
    const old = existing(conversation.id);
    if (!old) continue;
    const times = new Map(old.map((message) => [message.id, message.timestamp]));
    for (const message of conversation.messages as ViberMsg[]) {
      const before = times.get(message.id);
      if (before === undefined) continue;
      overlapping++;
      if (Math.abs(before - message.timestamp) > TIMESTAMP_TOLERANCE_MS) mismatched++;
    }
  }
  return { overlapping, mismatched, safe: mismatched <= overlapping * MAX_MISMATCH_SHARE };
}

export interface MergedConversation {
  /** Newest first. */
  messages: ViberMsg[];
  reactions?: Record<string, Reaction[]>;
  added: number;
  updated: number;
  unchanged: number;
  /** IDs of the messages the archive has that the newer export doesn't. They are in `messages`. */
  missing: string[];
  /**
   * Media keys whose files must stay as they are: an original the newer export only has a
   * thumbnail of, or the media of a message the newer export no longer has.
   */
  protectedMedia: string[];
}

const mediaKeysOf = (message: ViberMsg): string[] =>
  [message.media?.path, message.sticker?.path].filter((p): p is string => !!p).map(mediaKey);

/** Newest first; messages of the same millisecond by ID, as Viber numbers them in order. */
function isNewer(a: ViberMsg, b: ViberMsg): boolean {
  return a.timestamp !== b.timestamp ? a.timestamp > b.timestamp : Number(a.id) > Number(b.id);
}

/**
 * Merges a conversation of a newer export into the archive's:
 * - a message only the newer export has is added;
 * - a message both have is taken from the newer export (it may have been edited), except
 *   that an original media file is never given up for a thumbnail;
 * - a message only the archive has is kept, and reported as missing.
 */
export function mergeConversation(
  old: { messages: ViberMsg[]; reactions?: Record<string, Reaction[]> } | undefined,
  incoming: { messages: ViberMsg[]; reactions?: Record<string, Reaction[]> },
): MergedConversation {
  const oldById = new Map((old?.messages ?? []).map((message) => [message.id, message]));
  const incomingIds = new Set(incoming.messages.map((message) => message.id));
  const kept = (old?.messages ?? []).filter((message) => !incomingIds.has(message.id));
  const everyId = new Set([...incomingIds, ...kept.map((message) => message.id)]);

  let added = 0;
  let updated = 0;
  let unchanged = 0;
  const protectedMedia = kept.flatMap(mediaKeysOf);

  const taken = incoming.messages.map((message): ViberMsg => {
    const before = oldById.get(message.id);
    if (!before) {
      added++;
      return message;
    }

    let merged = message;
    // The archive has the file itself; the newer export has at best a thumbnail of it
    if (before.media?.status === "original" && before.media.path && message.media?.status !== "original") {
      merged = { ...merged, media: before.media };
      protectedMedia.push(mediaKey(before.media.path));
    }
    // The newer export can only point a quote at a message it has. The archive may know
    // the quoted message, kept from an earlier export
    const quoted = before.replyTo?.messageId;
    if (merged.replyTo && !merged.replyTo.messageId && quoted && everyId.has(quoted)) {
      merged = {
        ...merged,
        replyTo: {
          ...merged.replyTo,
          messageId: quoted,
          ...(before.replyTo?.author ? { author: before.replyTo.author } : {}),
        },
      };
    }

    if (JSON.stringify(merged) === JSON.stringify(before)) unchanged++;
    else updated++;
    return merged;
  });

  // Both lists are newest first: the newer export's order is kept as it is, and each kept
  // message goes where its time puts it
  const messages: ViberMsg[] = [];
  let next = 0;
  for (const message of taken) {
    while (next < kept.length && isNewer(kept[next], message)) messages.push(kept[next++]);
    messages.push(message);
  }
  messages.push(...kept.slice(next));

  // Reactions as the newer export has them; a kept message keeps the ones it had
  const reactions: Record<string, Reaction[]> = { ...(incoming.reactions ?? {}) };
  for (const message of kept) {
    const had = old?.reactions?.[message.id];
    if (had) reactions[message.id] = had;
  }

  return {
    messages,
    ...(Object.keys(reactions).length > 0 ? { reactions } : {}),
    added,
    updated,
    unchanged,
    missing: kept.map((message) => message.id),
    protectedMedia,
  };
}

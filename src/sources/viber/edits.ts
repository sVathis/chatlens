import type { ViberMsg } from "./types";

/**
 * Viber's own database sometimes keeps an edited message more than once: the message
 * itself, already holding its final text, and one more record for each edit, marked
 * edited and timed when the edit was made. Viber shows one message; an export has them
 * all, with nothing that links them. Roughly one edited message in five is like this.
 *
 * They are told apart from a message someone really sent twice by the edit mark and the
 * text: a record marked edited is folded into an earlier one that is not, by the same
 * person, of the same kind and with exactly the same text. Edit records in between, whose
 * text is nearly the same, are that message's earlier wordings and are folded with it.
 * Anything less certain is left as it is in the export: two bubbles.
 */

/** A short text may simply be said again ("ok"), so its edit must follow within the hour. */
const SHORT_TEXT = 40;
const SHORT_WINDOW_MS = 60 * 60 * 1000;
/** A long text the same to the letter and marked edited is no coincidence, a day apart or not. */
const LONG_WINDOW_MS = 24 * 60 * 60 * 1000;
/** How alike an edit in between must be to the final text (1 is the same pairs of letters). */
const SIMILAR = 0.6;

const FOLDED_KINDS = new Set(["text", "link", "post"]);

export interface ViberEditFolds {
  /** An edit record's ID, to the ID of the message it is a version of. */
  into: Map<string, string>;
  /** A message's ID, to its edit records, oldest first. */
  edits: Map<string, ViberMsg[]>;
}

function pairs(text: string): Map<string, number> {
  const counted = new Map<string, number>();
  for (let i = 0; i < text.length - 1; i++) {
    const pair = text.slice(i, i + 2);
    counted.set(pair, (counted.get(pair) ?? 0) + 1);
  }
  return counted;
}

/** How alike two texts are, from 0 to 1: the share of their pairs of letters they have in common. */
export function textSimilarity(a: string, b: string): number {
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return 0;
  const first = pairs(a);
  const second = pairs(b);
  let common = 0;
  for (const [pair, count] of first) common += Math.min(count, second.get(pair) ?? 0);
  return (2 * common) / (a.length - 1 + (b.length - 1));
}

const foldable = (message: ViberMsg) => FOLDED_KINDS.has(message.kind) && !!message.text;
const keyOf = (message: ViberMsg) => `${message.from}\n${message.kind}\n${message.text}`;

interface Original {
  message: ViberMsg;
  /** When its last edit record was made: earlier wordings are between it and the message. */
  until: number;
}

const cache = new WeakMap<ViberMsg[], ViberEditFolds>();

/**
 * Which records of a chat are edits of which messages. Worked out over the whole chat,
 * whatever part of it is on screen, so a message is the same however much is loaded.
 */
export function findViberEditFolds(messages: ViberMsg[]): ViberEditFolds {
  const cached = cache.get(messages);
  if (cached) return cached;

  const byTime = [...messages].sort((a, b) => a.timestamp - b.timestamp);
  const into = new Map<string, string>();
  const originals = new Map<string, Original>();

  // The edit records that say exactly what an earlier, unmarked record says
  const latestUnedited = new Map<string, ViberMsg>();
  for (const message of byTime) {
    if (!foldable(message)) continue;
    const key = keyOf(message);
    if (!message.edited) {
      latestUnedited.set(key, message);
      continue;
    }
    const original = latestUnedited.get(key);
    if (!original) continue;
    const window = message.text!.length < SHORT_TEXT ? SHORT_WINDOW_MS : LONG_WINDOW_MS;
    if (message.timestamp - original.timestamp > window) continue;
    into.set(message.id, original.id);
    originals.set(original.id, { message: original, until: message.timestamp });
  }

  // The earlier wordings: edit records between a message and its last edit
  if (originals.size) {
    const open = new Map<string, Original[]>();
    for (const message of byTime) {
      const started = originals.get(message.id);
      if (started) open.set(message.from, [...(open.get(message.from) ?? []), started]);
      if (!message.edited || !foldable(message) || into.has(message.id)) continue;
      const candidates = (open.get(message.from) ?? []).filter(
        (original) =>
          original.until >= message.timestamp &&
          original.message.kind === message.kind &&
          textSimilarity(original.message.text!, message.text!) >= SIMILAR,
      );
      // Between two messages it could be an edit of, it stays a message of its own
      if (candidates.length === 1) into.set(message.id, candidates[0].message.id);
    }
  }

  const edits = new Map<string, ViberMsg[]>();
  for (const message of byTime) {
    const original = into.get(message.id);
    if (original === undefined) continue;
    edits.set(original, [...(edits.get(original) ?? []), message]);
  }
  const folds = { into, edits };
  cache.set(messages, folds);
  return folds;
}

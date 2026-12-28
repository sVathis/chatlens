import type { Database } from "bun:sqlite";
import { CONVERSATION_ID_PARAM, MESSAGE_ID_PARAM } from "../src/constants/deepLink";
import type { MediaFiles, SourceId, SourceMessage } from "../src/model/chat";
import { getSource } from "../src/sources";
import type { ProcessedMessage } from "../src/types/messages";
import { foldForSearch, foldWithOffsets, htmlToText } from "../src/utils/plainText";
import type { Library } from "./library";

/**
 * Searching the library: every archive, every conversation, whatever its source.
 *
 * The viewer's own search reads one open conversation in the browser. This keeps, for
 * every message, the text it shows (message_index) and finds messages by it, by who sent
 * them and by when. Nothing here knows a source: each message's text is what its source's
 * adapter shows for it (SourceAdapter.process), read as plain text. The index holds
 * nothing of its own and can be made again from the stored messages at any time.
 */

/**
 * Raised when what is kept for a message changes, so archives indexed the old way are
 * indexed again when the server starts (see indexPending).
 */
export const INDEX_VERSION = 3;

interface Person {
  name: string | null;
  avatarKey: string | null;
}

/** What is kept for one shown message. */
interface IndexEntry {
  messageId: string;
  ts: number | null;
  senderId: string;
  personKey: string;
  senderName: string | null;
  isOwner: boolean;
  kind: string;
  text: string;
  extra: string;
  /** The records shown as part of it (a Viber edit record, a Skype translation's other half). */
  records: string[];
}

/** The parts that say something, each once, a line apiece. */
function lines(parts: (string | null | undefined)[]): string {
  const kept: string[] = [];
  for (const part of parts) {
    const text = part?.trim();
    if (text && !kept.includes(text)) kept.push(text);
  }
  return kept.join("\n");
}

function entryOf(shown: ProcessedMessage, people: Map<string, Person>): IndexEntry {
  const content = htmlToText(shown.content);
  const caption = htmlToText(shown.caption ?? "");
  const text = lines([
    content.text,
    caption.text,
    shown.attachment?.name,
    shown.link?.title,
    shown.link?.url,
    shown.contactCard?.name,
    shown.contactCard?.number,
  ]);
  // What the viewer's search also finds a message by: the message it quotes, what it said
  // before it was edited, and its tooltips
  const extra = lines(
    [
      shown.quote?.text,
      ...(shown.edits ?? []).map((edit) => edit.text),
      ...content.tooltips,
      ...caption.tooltips,
    ].filter((part) => part?.trim() !== text),
  );

  const time = Date.parse(shown.timestamp);
  const person = people.get(shown.from);
  return {
    messageId: shown.id,
    ts: Number.isNaN(time) ? null : time,
    senderId: shown.from ?? "",
    personKey: person?.avatarKey ?? shown.from ?? "",
    senderName: shown.displayName?.trim() || person?.name || null,
    isOwner: shown.isOwner,
    kind: shown.type,
    text,
    extra,
    records: (shown.mergedIds ?? []).filter((id) => id !== shown.id),
  };
}

/**
 * Text as the index compares it: folded, and any run of white space one plain space, as
 * in a query (see searchTerms), so a phrase is found across a line break or a blank line.
 */
export const comparable = (text: string) => foldForSearch(text).replace(/\s+/g, " ");

/**
 * Makes an archive's index again from its stored messages, and returns how many messages
 * it now holds. The caller's transaction decides whether it happens whole.
 *
 * The index is something worked out, so it never stands in the way of what it is worked
 * out from: a conversation whose messages can't be read as text, by its adapter or here,
 * is left out and logged, and the rest of the archive is indexed. Only a fault of the
 * database itself is thrown.
 */
export function indexArchive(db: Database, archiveId: number): number {
  const archive = db.query("SELECT source, owner_id FROM archives WHERE id = ?").get(archiveId) as {
    source: SourceId;
    owner_id: string;
  } | null;
  if (!archive) return 0;
  const source = getSource(archive.source);

  db.query("DELETE FROM message_index WHERE archive_id = ?").run(archiveId);
  db.query("DELETE FROM message_index_records WHERE archive_id = ?").run(archiveId);

  const people = new Map<string, Person>();
  const personRows = db
    .query("SELECT id, name, avatar_key FROM people WHERE archive_id = ?")
    .all(archiveId) as { id: string; name: string | null; avatar_key: string | null }[];
  for (const row of personRows) people.set(row.id, { name: row.name, avatarKey: row.avatar_key });

  // Which attachments the archive has, since a message says so when its file is missing.
  // The files themselves are not opened: only what messages say is read
  const mediaKeys = new Set(
    (db.query("SELECT key FROM media WHERE archive_id = ?").values(archiveId) as [string][]).map(([key]) => key),
  );
  const mediaFiles: MediaFiles = { has: (key) => mediaKeys.has(key), get: () => undefined };

  // An emoji-only conversation is shown as reactions on another's messages, not as text
  const conversations = db
    .query("SELECT id FROM conversations WHERE archive_id = ? AND emoji_only = 0 ORDER BY position")
    .values(archiveId) as [string][];
  const bodies = db.query(
    "SELECT body_json FROM messages WHERE archive_id = ? AND conversation_id = ? ORDER BY position",
  );
  const addRow = db.query(
    `INSERT INTO message_index (archive_id, conversation_id, message_id, ts, sender_id, person_key,
       sender_name, is_owner, kind, text, extra)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const addText = db.query("INSERT INTO message_fts (rowid, folded) VALUES (?, ?)");
  // A record is shown once; should an adapter ever show one twice, the first is kept
  const addRecord = db.query(
    `INSERT OR IGNORE INTO message_index_records (archive_id, conversation_id, record_id, message_id)
     VALUES (?, ?, ?, ?)`,
  );

  let indexed = 0;
  for (const [conversationId] of conversations) {
    // Worked out whole before anything is written, so a conversation is in the index all
    // or not at all
    let entries: IndexEntry[];
    try {
      const messages = (bodies.values(archiveId, conversationId) as [string][]).map(
        ([body]) => JSON.parse(body) as SourceMessage,
      );
      const shown = source.process(messages, { ownerId: archive.owner_id, swapped: false, mediaFiles });
      entries = shown.map((message) => entryOf(message, people));
    } catch (error) {
      console.error(
        `[search] A conversation of archive ${archiveId} couldn't be read for the index and is left out of searches:`,
        error,
      );
      continue;
    }
    for (const entry of entries) {
      const { lastInsertRowid } = addRow.run(
        archiveId,
        conversationId,
        entry.messageId,
        entry.ts,
        entry.senderId,
        entry.personKey,
        entry.senderName,
        entry.isOwner ? 1 : 0,
        entry.kind,
        entry.text,
        entry.extra,
      );
      addText.run(lastInsertRowid, comparable(`${entry.text}\n${entry.extra}`));
      for (const record of entry.records) addRecord.run(archiveId, conversationId, record, entry.messageId);
      indexed++;
    }
  }

  db.query("UPDATE archives SET index_version = ? WHERE id = ?").run(INDEX_VERSION, archiveId);
  return indexed;
}

export const behind = (db: Database) =>
  (
    db
      .query("SELECT id FROM archives WHERE state = 'ready' AND index_version <> ? ORDER BY id")
      .values(INDEX_VERSION) as [number][]
  ).map(([id]) => id);

/**
 * Indexes the archives that have no index, or one made an older way: those imported
 * before there was one. Each archive is done whole or not at all, taking its turn among
 * the changes to the library, and the server answers requests between two of them. One
 * that fails is logged and left for the next start; the others are still indexed.
 * Returns how many archives were indexed.
 */
export async function indexPending(library: Library): Promise<number> {
  const { db } = library;
  let done = 0;
  for (const archiveId of behind(db)) {
    try {
      await library.exclusive(() => {
        // It may have been removed, or imported into again, while this waited its turn
        if (!behind(db).includes(archiveId)) return;
        db.transaction(() => indexArchive(db, archiveId))();
        done++;
      });
    } catch (error) {
      console.error(`[search] Archive ${archiveId} couldn't be indexed; it is tried again at the next start:`, error);
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  return done;
}

/**
 * A time as SearchParams takes it, from a date ("2026-03-01", taken as UTC) or a full ISO
 * time: undefined when not given, null when it isn't one.
 */
export function parseTime(text: string | null | undefined): number | undefined | null {
  if (text === null || text === undefined) return undefined;
  const time = /^\d{4}-\d{2}-\d{2}/.test(text) ? Date.parse(text) : NaN;
  return Number.isNaN(time) ? null : time;
}

export interface SearchParams {
  /**
   * Words to find, in any order, each anywhere in a message (part of a word counts).
   * Words between double quotes are found together, as written. Case and accents don't
   * matter. Without any, every message the other limits allow is listed.
   */
  query?: string;
  archiveId?: number;
  /** Only this conversation (its ID, as links carry it). */
  conversationId?: string;
  /** Only messages this person sent: a key from listPeople. */
  person?: string;
  /** Only the chat between the owner and this person (both sides): a key from listPeople. */
  chatWith?: string;
  /** Only the owner's own messages (true), or only other people's (false). */
  mine?: boolean;
  /** Only messages at or after this time (milliseconds since 1970). */
  after?: number;
  /** Only messages before this time. */
  before?: number;
  /** How many to return: 20 unless said, 100 at most. */
  limit?: number;
  offset?: number;
}

export interface SearchHit {
  archiveId: string;
  source: SourceId;
  conversationId: string;
  conversationTitle: string;
  /** The message a link opens. */
  messageId: string;
  /** ISO time, or null when the message carries none that can be read. */
  timestamp: string | null;
  senderId: string;
  /** The sender as `person` takes it. */
  personKey: string;
  senderName: string | null;
  isOwner: boolean;
  kind: string;
  /** What the message says: all of it, or the part around the first word found. */
  text: string;
  /** True when `text` is a part. */
  textCut: boolean;
  /**
   * Set when the words were found not in what the message says but in the message it
   * quotes, an earlier wording of it or a tooltip: that text, or the part around the word.
   */
  foundIn?: string;
  /** The hash that opens the message in ChatLens: add it to the app's address. */
  link: string;
}

export interface SearchResult {
  /** How many messages match in all. */
  total: number;
  hits: SearchHit[];
  /** True while some archive is still being indexed: its messages may be missing. */
  indexing: boolean;
}

export const DEFAULT_LIMIT = 20;
export const MAX_LIMIT = 100;
// The index reads text three letters at a time: anything shorter is looked for the slow way
const INDEXED_LENGTH = 3;
const EXCERPT_LENGTH = 400;

/** A query's words, folded: quoted words as one, the rest one by one. */
export function searchTerms(query: string): string[] {
  const terms: string[] = [];
  for (const [, phrase, word] of query.matchAll(/"([^"]*)"|(\S+)/g)) {
    // A quote mark with no partner is not something to look for
    const written = (phrase ?? word.replaceAll('"', "")).trim().replace(/\s+/g, " ");
    const term = comparable(written);
    if (term && !terms.includes(term)) terms.push(term);
  }
  return terms;
}

/** All of a text, or the part of it around the first of the words that is in it. */
function excerpt(text: string, terms: string[]): { text: string; cut: boolean; found: boolean } {
  // The text as the index compares it (see comparable), each character with where in
  // `text` it came from
  const { folded, offsets } = foldWithOffsets(text);
  let searched = "";
  const from: number[] = [];
  for (let i = 0; i < folded.length; i++) {
    const space = /\s/.test(folded[i]);
    if (space && searched.endsWith(" ")) continue;
    searched += space ? " " : folded[i];
    from.push(offsets[i]);
  }

  let first = -1;
  for (const term of terms) {
    const at = searched.indexOf(term);
    if (at >= 0 && (first < 0 || at < first)) first = at;
  }
  const found = first >= 0;
  if (text.length <= EXCERPT_LENGTH) return { text, cut: false, found };

  // A third of the room before the word, the rest from it on
  const begin = found ? Math.max(0, from[first] - Math.floor(EXCERPT_LENGTH / 3)) : 0;
  const start = Math.min(begin, text.length - EXCERPT_LENGTH);
  // Whole characters only
  const characters = [...text.slice(start, start + EXCERPT_LENGTH + 1)];
  if (start > 0 && /^[\udc00-\udfff]/.test(characters[0] ?? "")) characters.shift();
  const end = start + EXCERPT_LENGTH < text.length;
  if (end) characters.pop();
  return { text: `${start > 0 ? "…" : ""}${characters.join("")}${end ? "…" : ""}`, cut: true, found };
}

/** The hash of a message's link, as the viewer reads it (src/utils/deepLink.ts). */
export function linkTo(conversationId: string, messageId: string): string {
  const params = new URLSearchParams();
  params.set(CONVERSATION_ID_PARAM, conversationId);
  params.set(MESSAGE_ID_PARAM, messageId);
  return `#${params.toString()}`;
}

// A chat with one other person is that person's: by their key where the archive has one,
// else by their ID (a Skype chat's own ID is the other person's)
const CHATS_WITH = `
  SELECT c2.archive_id, c2.id FROM conversations c2
  LEFT JOIN people p2 ON p2.archive_id = c2.archive_id AND p2.id = coalesce(c2.contact_id, c2.id)
  WHERE c2.kind = 'direct' AND coalesce(p2.avatar_key, c2.contact_id, c2.id) = ?`;

interface HitRow {
  archive_id: number;
  source: SourceId;
  conversation_id: string;
  title: string;
  message_id: string;
  ts: number | null;
  sender_id: string;
  person_key: string;
  sender_name: string | null;
  is_owner: number;
  kind: string;
  text: string;
  extra: string;
}

/** Finds messages, newest first. */
export function searchMessages(library: Library, params: SearchParams): SearchResult {
  const { db } = library;
  const terms = searchTerms(params.query ?? "");
  const where = ["a.state = 'ready'"];
  const values: (string | number)[] = [];

  const indexed = terms.filter((term) => [...term].length >= INDEXED_LENGTH);
  if (indexed.length > 0) {
    where.push("m.id IN (SELECT rowid FROM message_fts WHERE message_fts MATCH ?)");
    values.push(indexed.map((term) => `"${term.replaceAll('"', '""')}"`).join(" AND "));
  }
  for (const term of terms) {
    if (indexed.includes(term)) continue;
    where.push("instr((SELECT folded FROM message_fts WHERE rowid = m.id), ?) > 0");
    values.push(term);
  }
  if (params.archiveId !== undefined) {
    where.push("m.archive_id = ?");
    values.push(params.archiveId);
  }
  if (params.conversationId !== undefined) {
    where.push("m.conversation_id = ?");
    values.push(params.conversationId);
  }
  if (params.person !== undefined) {
    where.push("m.person_key = ?");
    values.push(params.person);
  }
  if (params.chatWith !== undefined) {
    where.push(`(m.archive_id, m.conversation_id) IN (${CHATS_WITH})`);
    values.push(params.chatWith);
  }
  if (params.mine !== undefined) {
    where.push("m.is_owner = ?");
    values.push(params.mine ? 1 : 0);
  }
  if (params.after !== undefined) {
    where.push("m.ts >= ?");
    values.push(params.after);
  }
  if (params.before !== undefined) {
    where.push("m.ts < ?");
    values.push(params.before);
  }

  const from = `
    FROM message_index m
    JOIN archives a ON a.id = m.archive_id
    JOIN conversations c ON c.archive_id = m.archive_id AND c.id = m.conversation_id
    WHERE ${where.join(" AND ")}`;
  const { total } = db.query(`SELECT count(*) AS total ${from}`).get(...values) as { total: number };

  const limit = Math.min(Math.max(1, Math.trunc(params.limit ?? DEFAULT_LIMIT)), MAX_LIMIT);
  const offset = Math.max(0, Math.trunc(params.offset ?? 0));
  const rows = db
    .query(
      `SELECT m.archive_id, a.source, m.conversation_id, c.title, m.message_id, m.ts, m.sender_id,
              m.person_key, m.sender_name, m.is_owner, m.kind, m.text, m.extra
       ${from}
       ORDER BY m.ts IS NULL, m.ts DESC, m.id DESC LIMIT ? OFFSET ?`,
    )
    .all(...values, limit, offset) as HitRow[];

  const hits = rows.map((row): SearchHit => {
    const own = excerpt(row.text, terms);
    const other = terms.length > 0 && !own.found ? excerpt(row.extra, terms) : null;
    return {
      archiveId: String(row.archive_id),
      source: row.source,
      conversationId: row.conversation_id,
      conversationTitle: row.title,
      messageId: row.message_id,
      timestamp: row.ts === null ? null : new Date(row.ts).toISOString(),
      senderId: row.sender_id,
      personKey: row.person_key,
      senderName: row.sender_name,
      isOwner: row.is_owner === 1,
      kind: row.kind,
      text: own.text,
      textCut: own.cut,
      ...(other?.found ? { foundIn: other.text } : {}),
      link: linkTo(row.conversation_id, row.message_id),
    };
  });

  return { total, hits, indexing: behind(db).length > 0 };
}

export interface PersonFound {
  /** What `person` and `chatWith` take: the same person in every archive it names them in. */
  key: string;
  name: string | null;
  number: string | null;
  /** True for the account an archive was exported from. */
  isOwner: boolean;
  /** How many messages of theirs the library holds. */
  messages: number;
  /** ISO time of their newest message. */
  lastMessage: string | null;
  archiveIds: string[];
}

/**
 * The people who sent messages, those with the most first. `query` keeps the ones whose
 * name, number or key has it (case and accents don't matter).
 */
export function listPeople(
  library: Library,
  options: { query?: string; archiveId?: number; limit?: number } = {},
): PersonFound[] {
  const rows = library.db
    .query(
      // The name and number are those on the person's newest message, picked out by rank:
      // with two max() in one grouped select SQLite may take bare columns from any row
      `WITH sent AS (
         SELECT m.person_key, m.archive_id, m.sender_id, m.sender_name, m.ts, m.is_owner,
                row_number() OVER (PARTITION BY m.person_key ORDER BY m.ts IS NULL, m.ts DESC, m.id DESC) AS rank
         FROM message_index m
         JOIN archives a ON a.id = m.archive_id
         WHERE a.state = 'ready' AND (?1 IS NULL OR m.archive_id = ?1)
       ),
       totals AS (
         SELECT person_key, max(ts) AS last, count(*) AS messages, max(is_owner) AS is_owner,
                group_concat(DISTINCT archive_id) AS archives
         FROM sent GROUP BY person_key
       )
       SELECT t.person_key, n.sender_name, p.name, p.number, t.last, t.messages, t.is_owner, t.archives
       FROM totals t
       JOIN sent n ON n.person_key = t.person_key AND n.rank = 1
       LEFT JOIN people p ON p.archive_id = n.archive_id AND p.id = n.sender_id
       ORDER BY t.messages DESC, t.person_key`,
    )
    .all(options.archiveId ?? null) as {
    person_key: string;
    sender_name: string | null;
    name: string | null;
    number: string | null;
    last: number | null;
    messages: number;
    is_owner: number;
    archives: string;
  }[];

  const wanted = comparable((options.query ?? "").trim());
  const limit = Math.min(Math.max(1, Math.trunc(options.limit ?? MAX_LIMIT)), 1000);
  const found: PersonFound[] = [];
  for (const row of rows) {
    const name = row.sender_name ?? row.name;
    if (wanted && ![name, row.number, row.person_key].some((part) => part && comparable(part).includes(wanted))) {
      continue;
    }
    found.push({
      key: row.person_key,
      name,
      number: row.number,
      isOwner: row.is_owner === 1,
      messages: row.messages,
      lastMessage: row.last === null ? null : new Date(row.last).toISOString(),
      archiveIds: row.archives.split(","),
    });
    if (found.length === limit) break;
  }
  return found;
}

export interface ConversationFound {
  archiveId: string;
  source: SourceId;
  conversationId: string;
  title: string;
  /** "direct", "group", "community" or "service", where the source says. */
  kind: string | null;
  memberCount: number | null;
  /** In a chat with one other person, that person's key (as `person` and `chatWith` take it). */
  withPerson: string | null;
  /** How many messages the viewer shows in it (what readMessages counts). */
  messages: number;
  /** ISO time of its newest message. */
  lastActivity: string;
  /** The hash that opens the conversation in ChatLens. */
  link: string;
}

/**
 * The conversations, the most recently active first. `query` keeps those whose title has
 * it (case and accents don't matter); `chatWith` keeps the chats with one person (a key
 * from listPeople). Emoji-only conversations are left out: they are shown as reactions on
 * other messages, and have no messages of their own in the index. `indexing` is true
 * while some archive is still being indexed: its conversations' counts may be short.
 */
export function listConversations(
  library: Library,
  options: { query?: string; archiveId?: number; chatWith?: string; limit?: number; offset?: number } = {},
): { total: number; conversations: ConversationFound[]; indexing: boolean } {
  const { db } = library;
  const where = ["a.state = 'ready'", "c.emoji_only = 0"];
  const values: (string | number)[] = [];
  if (options.archiveId !== undefined) {
    where.push("c.archive_id = ?");
    values.push(options.archiveId);
  }
  if (options.chatWith !== undefined) {
    where.push(`(c.archive_id, c.id) IN (${CHATS_WITH})`);
    values.push(options.chatWith);
  }
  const rows = db
    .query(
      `SELECT c.archive_id, a.source, c.id, c.title, c.kind, c.member_count, c.last_activity,
              CASE WHEN c.kind = 'direct' THEN coalesce(p.avatar_key, c.contact_id, c.id) END AS with_person
       FROM conversations c
       JOIN archives a ON a.id = c.archive_id
       LEFT JOIN people p ON p.archive_id = c.archive_id AND p.id = coalesce(c.contact_id, c.id)
       WHERE ${where.join(" AND ")}
       ORDER BY c.last_activity DESC, c.archive_id DESC, c.position`,
    )
    .all(...values) as {
    archive_id: number;
    source: SourceId;
    id: string;
    title: string;
    kind: string | null;
    member_count: number | null;
    last_activity: string;
    with_person: string | null;
  }[];

  const wanted = comparable((options.query ?? "").trim());
  const matching = wanted ? rows.filter((row) => comparable(row.title).includes(wanted)) : rows;
  const limit = Math.min(Math.max(1, Math.trunc(options.limit ?? 50)), 200);
  const offset = Math.max(0, Math.trunc(options.offset ?? 0));
  const shown = db.query(
    "SELECT count(*) AS n FROM message_index WHERE archive_id = ? AND conversation_id = ?",
  );
  return {
    total: matching.length,
    conversations: matching.slice(offset, offset + limit).map((row) => {
      const params = new URLSearchParams();
      params.set(CONVERSATION_ID_PARAM, row.id);
      return {
        archiveId: String(row.archive_id),
        source: row.source,
        conversationId: row.id,
        title: row.title,
        kind: row.kind,
        memberCount: row.member_count,
        withPerson: row.with_person,
        messages: (shown.get(row.archive_id, row.id) as { n: number }).n,
        lastActivity: row.last_activity,
        link: `#${params.toString()}`,
      };
    }),
    indexing: behind(db).length > 0,
  };
}

export interface ReadParams {
  conversationId: string;
  /**
   * The archive to read it from. Two exports of one account can share a conversation:
   * without one, the most recently changed archive that has the conversation (and the
   * message, when one is given) is read.
   */
  archiveId?: number;
  /**
   * The messages around this one, which is in the middle. A record shown as part of
   * another message (a Viber edit record) stands for that message, as its link does.
   */
  messageId?: string;
  /** From this place on (0 is the oldest message). */
  start?: number;
  /** From the first message at or after this time (milliseconds since 1970). */
  after?: number;
  /** How many: 30 unless said, 200 at most. */
  limit?: number;
}

export interface MessageRead {
  /** Where it is in the conversation, as the viewer shows it: 0 is the oldest. */
  position: number;
  messageId: string;
  timestamp: string | null;
  senderId: string;
  personKey: string;
  senderName: string | null;
  isOwner: boolean;
  kind: string;
  /** What the message says; a very long one is cut (`textCut`). */
  text: string;
  textCut: boolean;
  link: string;
}

export interface ConversationRead {
  archiveId: string;
  source: SourceId;
  conversationId: string;
  conversationTitle: string;
  /** How many messages it has in all. */
  total: number;
  /** The position of the first message given. */
  start: number;
  /** Oldest first. */
  messages: MessageRead[];
  /** The other archives that have this conversation too. */
  otherArchiveIds: string[];
  /**
   * Set when messageId names a record shown as part of another message (a Viber edit
   * record, a Skype translation's other half): that message's ID, as `messages` has it.
   */
  shownAs?: string;
  /** True while this archive is still being indexed: its messages may be missing. */
  indexing: boolean;
  /**
   * Set when the conversation has stored messages but none could be read as text for the
   * index (the server's log says why), so none are given.
   */
  notIndexed?: true;
}

export const DEFAULT_READ_LIMIT = 30;
export const MAX_READ_LIMIT = 200;
const MAX_READ_TEXT = 4000;

/**
 * Some of a conversation's messages, in the order the viewer shows them, oldest first:
 * those around a message, from a place or a time on, or else the newest. `missing` says
 * what wasn't found.
 */
export function readMessages(
  library: Library,
  params: ReadParams,
): ConversationRead | { missing: "conversation" } | { missing: "message"; indexing: boolean } {
  const { db } = library;
  const { conversationId, messageId } = params;

  const archives = (
    db
      .query(
        `SELECT a.id FROM archives a
         WHERE a.state = 'ready' AND a.id IN (SELECT archive_id FROM conversations WHERE id = ?)
         ORDER BY a.updated_at DESC, a.id DESC`,
      )
      .values(conversationId) as [number][]
  ).map(([id]) => id);
  const holding =
    params.archiveId === undefined ? archives : archives.filter((id) => id === params.archiveId);
  if (holding.length === 0) return { missing: "conversation" };

  // The index keeps messages in the order the adapter shows them, newest first, so a
  // higher row ID is an older message
  const rowOf = db.query(
    "SELECT min(id) AS id FROM message_index WHERE archive_id = ? AND conversation_id = ? AND message_id = ?",
  );
  const shownIn = db.query(
    "SELECT message_id FROM message_index_records WHERE archive_id = ? AND conversation_id = ? AND record_id = ?",
  );
  /** The index row of a message in an archive, by its own ID or a record's shown in it. */
  const find = (archive: number, id: string): { row: number; shownAs?: string } | null => {
    const own = (rowOf.get(archive, conversationId, id) as { id: number | null }).id;
    if (own !== null) return { row: own };
    const record = shownIn.get(archive, conversationId, id) as { message_id: string } | null;
    if (!record) return null;
    const row = (rowOf.get(archive, conversationId, record.message_id) as { id: number | null }).id;
    return row === null ? null : { row, shownAs: record.message_id };
  };

  const pending = behind(db);
  let archiveId = holding[0];
  let target: { row: number; shownAs?: string } | null = null;
  if (messageId !== undefined) {
    for (const id of holding) {
      target = find(id, messageId);
      if (target) {
        archiveId = id;
        break;
      }
    }
    if (!target) return { missing: "message", indexing: holding.some((id) => pending.includes(id)) };
  }

  const conversation = db
    .query(
      `SELECT a.source, c.title, c.emoji_only,
              EXISTS (SELECT 1 FROM messages m WHERE m.archive_id = c.archive_id AND m.conversation_id = c.id) AS stored
       FROM conversations c JOIN archives a ON a.id = c.archive_id
       WHERE c.archive_id = ? AND c.id = ?`,
    )
    .get(archiveId, conversationId) as { source: SourceId; title: string; emoji_only: number; stored: number };
  const { total } = db
    .query("SELECT count(*) AS total FROM message_index WHERE archive_id = ? AND conversation_id = ?")
    .get(archiveId, conversationId) as { total: number };
  const olderThan = (row: number) =>
    (
      db
        .query("SELECT count(*) AS n FROM message_index WHERE archive_id = ? AND conversation_id = ? AND id > ?")
        .get(archiveId, conversationId, row) as { n: number }
    ).n;

  const limit = Math.min(Math.max(1, Math.trunc(params.limit ?? DEFAULT_READ_LIMIT)), MAX_READ_LIMIT);
  let start: number;
  if (target !== null) {
    start = Math.min(olderThan(target.row) - Math.floor(limit / 2), total - limit);
  } else if (params.after !== undefined) {
    const { id } = db
      .query("SELECT max(id) AS id FROM message_index WHERE archive_id = ? AND conversation_id = ? AND ts >= ?")
      .get(archiveId, conversationId, params.after) as { id: number | null };
    start = id === null ? total : olderThan(id);
  } else if (params.start !== undefined) {
    start = Math.trunc(params.start);
  } else {
    start = total - limit;
  }
  start = Math.max(0, start);

  const rows = db
    .query(
      `SELECT message_id, ts, sender_id, person_key, sender_name, is_owner, kind, text
       FROM message_index WHERE archive_id = ? AND conversation_id = ?
       ORDER BY id DESC LIMIT ? OFFSET ?`,
    )
    .all(archiveId, conversationId, limit, start) as Omit<HitRow, "archive_id" | "source" | "conversation_id" | "title" | "extra">[];

  return {
    archiveId: String(archiveId),
    source: conversation.source,
    conversationId,
    conversationTitle: conversation.title,
    total,
    start,
    messages: rows.map((row, index): MessageRead => {
      const cut = row.text.length > MAX_READ_TEXT;
      return {
        position: start + index,
        messageId: row.message_id,
        timestamp: row.ts === null ? null : new Date(row.ts).toISOString(),
        senderId: row.sender_id,
        personKey: row.person_key,
        senderName: row.sender_name,
        isOwner: row.is_owner === 1,
        kind: row.kind,
        // Whole characters only
        text: cut ? `${row.text.slice(0, MAX_READ_TEXT).replace(/[\ud800-\udbff]$/, "")}…` : row.text,
        textCut: cut,
        link: linkTo(conversationId, row.message_id),
      };
    }),
    otherArchiveIds: archives.filter((id) => id !== archiveId).map(String),
    ...(target?.shownAs !== undefined ? { shownAs: target.shownAs } : {}),
    indexing: pending.includes(archiveId),
    // An emoji-only conversation is shown as reactions, so it has no messages to give
    ...(total === 0 && conversation.stored === 1 && conversation.emoji_only === 0 && !pending.includes(archiveId)
      ? { notIndexed: true as const }
      : {}),
  };
}

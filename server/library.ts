import type { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { constants, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { copyFile, stat } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import type { ChatConversation, ChatExport, ChatPerson } from "../src/model/chat";
import type {
  ArchiveDetails,
  ArchiveSummary,
  ConversationSummary,
  ImportCounts,
  ImportLogEntry,
  OpenedArchive,
} from "../src/storage/types";
import { openDatabase } from "./db";
import { indexArchive } from "./search";

/** The library on disk: the database, and the media folder beside it. */
export interface Library {
  /** This library's own ID, made once and kept in its database. */
  id: string;
  db: Database;
  mediaDir: string;
  /**
   * Runs work that changes the library (an import, a removal) on its own: each waits for
   * the one before it, so two browser tabs can't change the same archive at once. An
   * import is long and lets the server answer other requests while it copies files.
   */
  exclusive<T>(work: () => T | Promise<T>): Promise<T>;
  close(): void;
}

export function openLibrary(dataDir: string): Library {
  const db = openDatabase(dataDir);
  const mediaDir = resolve(dataDir, "media");
  mkdirSync(mediaDir, { recursive: true });

  // An import the server didn't live to finish left an archive that was never listed:
  // clear it and the media copied for it away
  db.query("DELETE FROM archives WHERE state = 'importing'").run();

  // What this library signs the folders it makes with (see OWNER_FILE)
  db.query("INSERT OR IGNORE INTO settings (key, value) VALUES ('library_id', ?)").run(randomUUID());
  const { value: id } = db.query("SELECT value FROM settings WHERE key = 'library_id'").get() as {
    value: string;
  };

  let last: Promise<unknown> = Promise.resolve();
  const library: Library = {
    id,
    db,
    mediaDir,
    exclusive: (work) => {
      // After whatever is under way, whether it worked or not
      const run = last.then(work, work);
      last = run.catch(() => {});
      return run;
    },
    close: () => db.close(),
  };
  // And whatever any unfinished change left in the media folder
  tidyMedia(library);
  return library;
}

/** A file to copy into the library: its key in the export, and where it is now. */
export interface MediaToStore {
  key: string;
  file: string;
}

export interface ArchiveToStore {
  /** The export in the shared model. Its `mediaFiles` are not used: see `media`. */
  data: Omit<ChatExport, "mediaFiles">;
  label: string;
  accountKey?: string | null;
  /** The list's line for a conversation, as the source's adapter words it. */
  preview: (conversation: ChatConversation) => string;
  media?: MediaToStore[];
  /** For the import log, when the export came from a source folder. */
  importRecord?: ImportRecord;
}

export interface ImportRecord {
  sourcePath: string;
  exportStamp: string;
}

interface ArchiveRow {
  id: number;
  source: string;
  owner_id: string;
  label: string;
  exported_at: string;
}

const toSummary = (row: ArchiveRow): ArchiveSummary => ({
  id: String(row.id),
  source: row.source as ArchiveSummary["source"],
  ownerId: row.owner_id,
  exportedAt: row.exported_at,
  label: row.label,
});

// An extension is kept on the stored file only when it is plainly one, so nothing from
// export data shapes a path
const SAFE_EXTENSION = /\.[a-z0-9]{1,8}$/;
function storedName(index: number, key: string): string {
  const extension = SAFE_EXTENSION.exec(key.toLowerCase())?.[0] ?? "";
  return `${index.toString(36).padStart(6, "0")}${extension}`;
}

/** A media file copied into the library, ready for its row. */
export interface CopiedMedia {
  key: string;
  /** Its place under the media folder. */
  path: string;
  size: number;
  sha256: string;
}

/**
 * Copies files into an archive's media folder, one at a time and without holding the
 * server up: this is the long part of an import. Names start with `prefix`, which the
 * caller makes unique within the archive. Nothing is ever written over; `copied` is filled
 * as it goes, so the caller can take back what was copied if something fails. Each file's
 * size and hash are taken from the copy.
 */
export async function copyMedia(
  library: Library,
  archiveId: number,
  media: MediaToStore[],
  prefix: string,
  copied: CopiedMedia[],
): Promise<void> {
  const dir = join(library.mediaDir, String(archiveId));
  for (const [index, { key, file }] of media.entries()) {
    const name = prefix + storedName(index, key);
    const destination = join(dir, name);
    await copyFile(file, destination, constants.COPYFILE_EXCL);
    // Listed before it is measured, so it is taken back if measuring fails
    const entry: CopiedMedia = { key, path: `${archiveId}/${name}`, size: 0, sha256: "" };
    copied.push(entry);
    // What the library now holds, not what the source held a moment ago
    entry.size = (await stat(destination)).size;
    entry.sha256 = await hashFile(destination);
  }
}

/** The SHA-256 of a file's contents, read in pieces. */
export async function hashFile(file: string): Promise<string> {
  const hasher = new Bun.CryptoHasher("sha256");
  const reader = Bun.file(file).stream().getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    hasher.update(value);
  }
  return hasher.digest("hex");
}

/**
 * Removes a file or folder the library no longer needs, after the change that made it
 * unneeded is already in the database. A failure here must not fail that change (it has
 * happened): it is logged, and tidyMedia clears what is left the next time the library opens.
 */
export function discard(path: string): void {
  try {
    rmSync(path, { recursive: true, force: true });
  } catch (error) {
    console.error("[library] Couldn't remove what is no longer needed; it will be cleared later:", path, error);
  }
}

/**
 * The file that says a media folder is this library's own. It is written when the library
 * makes the folder, and holds the library's ID. Nothing else gives the library the right
 * to remove from a folder: not the folder's name, and not that an archive of that number
 * once existed or was once reserved. A folder that was already there when an import
 * wanted its number (left by something else, or restored from a backup) has no such file,
 * and is never touched.
 */
const OWNER_FILE = ".chatlens-media";

/** Whether the library made this folder itself. */
export function ownsMediaDir(library: Library, dir: string): boolean {
  try {
    return readFileSync(join(dir, OWNER_FILE), "utf8").trim() === library.id;
  } catch {
    return false;
  }
}

/**
 * Makes an archive's media folder, and marks it as the library's. Fails if a folder is
 * already there: that one isn't this archive's, so it is neither written into nor marked.
 */
export function createMediaDir(library: Library, archiveId: number): string {
  const dir = join(library.mediaDir, String(archiveId));
  mkdirSync(dir);
  writeFileSync(join(dir, OWNER_FILE), `${library.id}\n`);
  return dir;
}

/** An archive's media folder, made if it has none. One the library didn't make is refused. */
export function ensureMediaDir(library: Library, archiveId: number): string {
  const dir = join(library.mediaDir, String(archiveId));
  if (!existsSync(dir)) return createMediaDir(library, archiveId);
  if (!ownsMediaDir(library, dir)) {
    throw new Error(`The media folder ${dir} was not made by this library; nothing is written into it.`);
  }
  return dir;
}

/**
 * Clears the media folder of what no row accounts for: files copied for an import that
 * never finished, files a merge replaced, the folder of an archive that was removed.
 * Only folders the library made itself (see OWNER_FILE) are looked into:
 * - one whose archive is gone is removed;
 * - in an archive's, a file that no media row points at is removed.
 * A file a row points at is never removed, and neither is anything in a folder the
 * library didn't make, whatever its name.
 */
export function tidyMedia(library: Library): void {
  const { db, mediaDir } = library;
  const archives = new Set(
    (db.query("SELECT id FROM archives").all() as { id: number }[]).map((row) => row.id),
  );
  const paths = db.query("SELECT path FROM media WHERE archive_id = ?");

  for (const entry of readdirSync(mediaDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^[1-9][0-9]*$/.test(entry.name)) continue;
    const id = Number(entry.name);
    const dir = join(mediaDir, entry.name);
    if (!ownsMediaDir(library, dir)) continue;
    if (!archives.has(id)) {
      discard(dir);
      continue;
    }
    const referenced = new Set((paths.all(id) as { path: string }[]).map((row) => row.path));
    for (const file of readdirSync(dir, { withFileTypes: true })) {
      if (file.isFile() && file.name !== OWNER_FILE && !referenced.has(`${id}/${file.name}`)) {
        discard(join(dir, file.name));
      }
    }
  }
}

/** Writes a conversation's row and its messages (newest first). */
export function insertConversation(
  db: Database,
  archiveId: number,
  position: number,
  conversation: ChatConversation,
  preview: string,
  missingSince: (messageId: string) => number | null = () => null,
): void {
  db.query(
    `INSERT INTO conversations (archive_id, id, position, title, kind, member_count, contact_id,
       avatar_key, last_activity, message_count, preview, emoji_only, shown_on_json, reactions_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    archiveId,
    conversation.id,
    position,
    conversation.title,
    conversation.kind ?? null,
    conversation.memberCount ?? null,
    conversation.contactId ?? null,
    conversation.avatarKey ?? null,
    conversation.lastActivity,
    conversation.messages.length,
    preview,
    conversation.emojiOnly ? 1 : 0,
    conversation.shownOn ? JSON.stringify(conversation.shownOn) : null,
    conversation.reactions ? JSON.stringify(conversation.reactions) : null,
  );
  insertMessages(db, archiveId, conversation, missingSince);
}

export function insertMessages(
  db: Database,
  archiveId: number,
  conversation: Pick<ChatConversation, "id" | "messages">,
  missingSince: (messageId: string) => number | null = () => null,
): void {
  const addMessage = db.query(
    `INSERT INTO messages (archive_id, conversation_id, id, position, body_json, missing_since_import)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );
  conversation.messages.forEach((message, index) => {
    addMessage.run(
      archiveId,
      conversation.id,
      message.id,
      index,
      JSON.stringify(message),
      missingSince(message.id),
    );
  });
}

export function upsertPeople(
  db: Database,
  archiveId: number,
  people: Record<string, ChatPerson> | undefined,
): void {
  const put = db.query(
    `INSERT INTO people (archive_id, id, name, number, avatar_key) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (archive_id, id) DO UPDATE SET
       name = excluded.name, number = excluded.number, avatar_key = excluded.avatar_key`,
  );
  for (const [id, person] of Object.entries(people ?? {})) {
    put.run(archiveId, id, person.name ?? null, person.number ?? null, person.avatarKey ?? null);
  }
}

export type { ImportCounts };

export function recordImport(
  db: Database,
  archiveId: number,
  record: ImportRecord,
  counts: ImportCounts,
): number {
  const { id } = db
    .query(
      `INSERT INTO imports (archive_id, source_path, export_stamp, imported_at, added, updated, unchanged, kept_missing, conflicting)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
    )
    .get(
      archiveId,
      record.sourcePath,
      record.exportStamp,
      new Date().toISOString(),
      counts.added,
      counts.updated,
      counts.unchanged,
      counts.keptMissing,
      counts.conflicting,
    ) as { id: number };
  return id;
}

/**
 * Stores an export as a new archive. The archive is first only reserved (not listed), its
 * media is copied in, and then all of its rows are written in one transaction, which is
 * also what makes it appear. If anything fails, the database and the media folder are
 * left as they were. The files in `media` are only read.
 */
export async function storeArchive(library: Library, input: ArchiveToStore): Promise<ArchiveSummary> {
  const { db } = library;
  const { data } = input;
  const media = input.media ?? [];
  const now = new Date().toISOString();

  const row = db
    .query(
      `INSERT INTO archives (source, account_key, owner_id, label, exported_at, created_at, updated_at, state)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'importing') RETURNING id, source, owner_id, label, exported_at`,
    )
    .get(data.source, input.accountKey ?? null, data.ownerId, input.label, data.exportedAt, now, now) as ArchiveRow;
  const archiveId = row.id;
  let archiveDir: string | null = null;

  try {
    const copied: CopiedMedia[] = [];
    if (media.length > 0) {
      // Fails if the folder is already there (left by something else, or restored from a
      // backup): that one isn't this archive's, so it is not written into. Only once it
      // is made is it ours to remove, should anything below fail
      archiveDir = createMediaDir(library, archiveId);
      await copyMedia(library, archiveId, media, "", copied);
    }

    db.transaction(() => {
      upsertPeople(db, archiveId, data.people);
      data.conversations.forEach((conversation, position) => {
        insertConversation(db, archiveId, position, conversation, input.preview(conversation));
      });
      const addMedia = db.query("INSERT INTO media (archive_id, key, path, size, sha256) VALUES (?, ?, ?, ?, ?)");
      for (const file of copied) addMedia.run(archiveId, file.key, file.path, file.size, file.sha256);
      if (input.importRecord) {
        const added = data.conversations.reduce((sum, c) => sum + c.messages.length, 0);
        recordImport(db, archiveId, input.importRecord, {
          added,
          updated: 0,
          unchanged: 0,
          keptMissing: 0,
          conflicting: 0,
        });
      }
      // What its messages say, for searching: part of the archive from the moment it appears
      indexArchive(db, archiveId);
      db.query("UPDATE archives SET state = 'ready' WHERE id = ?").run(archiveId);
    })();
    return toSummary(row);
  } catch (error) {
    db.query("DELETE FROM archives WHERE id = ?").run(archiveId);
    if (archiveDir) rmSync(archiveDir, { recursive: true, force: true });
    throw error;
  }
}

/**
 * Removes an archive: its rows, then its media folder. Contact pictures are not part of
 * an archive and stay. False when there is no such archive.
 */
export function removeArchive(library: Library, archiveId: number): boolean {
  const { changes } = library.db
    .query("DELETE FROM archives WHERE id = ? AND state = 'ready'")
    .run(archiveId);
  if (changes === 0) return false;
  // The archive is gone whatever becomes of its folder
  const dir = join(library.mediaDir, String(archiveId));
  if (ownsMediaDir(library, dir)) discard(dir);
  return true;
}

/**
 * The archives, most recently changed first; or only those with a given conversation; or,
 * with a message ID too, only those that have that message in that conversation. Two
 * exports of one account share conversations but not every message, so a link is looked
 * for by its message.
 */
export function listArchives(
  library: Library,
  conversationId?: string,
  messageId?: string,
): ArchiveSummary[] {
  const columns = "id, source, owner_id, label, exported_at";
  const order = "ORDER BY updated_at DESC, id DESC";
  const { db } = library;
  const rows = (
    conversationId === undefined
      ? db.query(`SELECT ${columns} FROM archives WHERE state = 'ready' ${order}`).all()
      : messageId === undefined
        ? db
            .query(
              `SELECT ${columns} FROM archives
               WHERE state = 'ready'
                 AND id IN (SELECT archive_id FROM conversations WHERE id = ?) ${order}`,
            )
            .all(conversationId)
        : db
            .query(
              `SELECT ${columns} FROM archives
               WHERE state = 'ready'
                 AND id IN (SELECT archive_id FROM messages WHERE conversation_id = ? AND id = ?)
               ${order}`,
            )
            .all(conversationId, messageId)
  ) as ArchiveRow[];
  return rows.map(toSummary);
}

/** Every archive with its size and its import log, for the Library screen. */
export function describeArchives(library: Library): ArchiveDetails[] {
  const { db } = library;
  const count = (table: string, archiveId: number) =>
    (db.query(`SELECT count(*) AS n FROM ${table} WHERE archive_id = ?`).get(archiveId) as { n: number }).n;
  const log = db.query(
    `SELECT id, source_path, export_stamp, imported_at, added, updated, unchanged, kept_missing, conflicting
     FROM imports WHERE archive_id = ? ORDER BY id DESC`,
  );

  return listArchives(library).map((archive) => {
    const id = Number(archive.id);
    const rows = log.all(id) as {
      id: number;
      source_path: string;
      export_stamp: string;
      imported_at: string;
      added: number;
      updated: number;
      unchanged: number;
      kept_missing: number;
      conflicting: number;
    }[];
    return {
      ...archive,
      conversations: count("conversations", id),
      messages: count("messages", id),
      mediaFiles: count("media", id),
      imports: rows.map(
        (row): ImportLogEntry => ({
          id: row.id,
          sourcePath: row.source_path,
          exportStamp: row.export_stamp,
          importedAt: row.imported_at,
          added: row.added,
          updated: row.updated,
          unchanged: row.unchanged,
          keptMissing: row.kept_missing,
          conflicting: row.conflicting,
        }),
      ),
    };
  });
}

/** An archive's ID as the database has it, or null for anything that isn't one. */
export function parseArchiveId(text: string): number | null {
  return /^[1-9][0-9]{0,14}$/.test(text) ? Number(text) : null;
}

interface ConversationRow {
  id: string;
  title: string;
  kind: string | null;
  member_count: number | null;
  contact_id: string | null;
  avatar_key: string | null;
  last_activity: string;
  message_count: number;
  preview: string;
  emoji_only: number;
  shown_on_json: string | null;
}

/** Everything about an archive except its messages, and the keys of its media. */
export function readArchive(
  library: Library,
  archiveId: number,
): (OpenedArchive & { mediaKeys: string[] }) | null {
  const { db } = library;
  const row = db
    .query("SELECT id, source, owner_id, label, exported_at FROM archives WHERE id = ? AND state = 'ready'")
    .get(archiveId) as ArchiveRow | null;
  if (!row) return null;

  const people: Record<string, ChatPerson> = {};
  const personRows = db
    .query("SELECT id, name, number, avatar_key FROM people WHERE archive_id = ?")
    .all(archiveId) as { id: string; name: string | null; number: string | null; avatar_key: string | null }[];
  for (const person of personRows) {
    people[person.id] = {
      ...(person.name !== null ? { name: person.name } : {}),
      ...(person.number !== null ? { number: person.number } : {}),
      ...(person.avatar_key !== null ? { avatarKey: person.avatar_key } : {}),
    };
  }

  const conversationRows = db
    .query(
      `SELECT id, title, kind, member_count, contact_id, avatar_key, last_activity, message_count,
              preview, emoji_only, shown_on_json
       FROM conversations WHERE archive_id = ? ORDER BY position`,
    )
    .all(archiveId) as ConversationRow[];
  const conversations = conversationRows.map(
    (c): ConversationSummary => ({
      id: c.id,
      title: c.title,
      ...(c.kind !== null ? { kind: c.kind as ConversationSummary["kind"] } : {}),
      ...(c.member_count !== null ? { memberCount: c.member_count } : {}),
      ...(c.contact_id !== null ? { contactId: c.contact_id } : {}),
      ...(c.avatar_key !== null ? { avatarKey: c.avatar_key } : {}),
      ...(c.emoji_only ? { emojiOnly: true } : {}),
      ...(c.shown_on_json !== null ? { shownOn: JSON.parse(c.shown_on_json) } : {}),
      lastActivity: c.last_activity,
      messageCount: c.message_count,
      preview: c.preview,
    }),
  );

  const mediaKeys = (
    db.query("SELECT key FROM media WHERE archive_id = ? ORDER BY key").all(archiveId) as { key: string }[]
  ).map((m) => m.key);

  return { archive: toSummary(row), people, conversations, mediaKeys };
}

/**
 * A conversation's messages (newest first) and reactions, as the JSON text of a
 * ConversationContents: the stored messages are put together as they are, without being
 * parsed. Null when the archive has no such conversation.
 */
export function readConversationJson(
  library: Library,
  archiveId: number,
  conversationId: string,
): string | null {
  const { db } = library;
  const conversation = db
    .query("SELECT reactions_json FROM conversations WHERE archive_id = ? AND id = ?")
    .get(archiveId, conversationId) as { reactions_json: string | null } | null;
  if (!conversation) return null;

  const bodies = db
    .query(
      "SELECT body_json FROM messages WHERE archive_id = ? AND conversation_id = ? ORDER BY position",
    )
    .values(archiveId, conversationId) as [string][];
  const messages = `[${bodies.map(([body]) => body).join(",")}]`;
  return conversation.reactions_json === null
    ? `{"messages":${messages}}`
    : `{"messages":${messages},"reactions":${conversation.reactions_json}}`;
}

export interface StoredMedia {
  /** The file on disk, always inside the library's media folder. */
  file: string;
  size: number;
}

/** Where an archive's media file is, by its key. The key is only looked up, never used as a path. */
export function findMedia(library: Library, archiveId: number, key: string): StoredMedia | null {
  const row = library.db
    .query("SELECT path, size FROM media WHERE archive_id = ? AND key = ?")
    .get(archiveId, key) as { path: string; size: number } | null;
  if (!row) return null;

  const file = resolve(library.mediaDir, row.path);
  // The path is the server's own, but a database can be edited: stay in the media folder
  if (!file.startsWith(library.mediaDir + sep)) return null;
  return { file, size: row.size };
}

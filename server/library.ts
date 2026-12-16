import type { Database } from "bun:sqlite";
import { copyFileSync, constants, mkdirSync, rmSync, statSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import type { ChatConversation, ChatExport, ChatPerson } from "../src/model/chat";
import type { ArchiveSummary, ConversationSummary, OpenedArchive } from "../src/storage/types";
import { openDatabase } from "./db";

/** The library on disk: the database, and the media folder beside it. */
export interface Library {
  db: Database;
  mediaDir: string;
  close(): void;
}

export function openLibrary(dataDir: string): Library {
  const db = openDatabase(dataDir);
  const mediaDir = resolve(dataDir, "media");
  mkdirSync(mediaDir, { recursive: true });
  return { db, mediaDir, close: () => db.close() };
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

/**
 * Stores an export as a new archive: its rows in one transaction, and its media copied
 * into the library. If anything fails, the database and the media folder are left as
 * they were. The files in `media` are only read.
 */
export function storeArchive(library: Library, input: ArchiveToStore): ArchiveSummary {
  const { db, mediaDir } = library;
  const { data } = input;
  let archiveDir: string | null = null;

  try {
    return db.transaction(() => {
      const now = new Date().toISOString();
      const row = db
        .query(
          `INSERT INTO archives (source, account_key, owner_id, label, exported_at, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id, source, owner_id, label, exported_at`,
        )
        .get(
          data.source,
          input.accountKey ?? null,
          data.ownerId,
          input.label,
          data.exportedAt,
          now,
          now,
        ) as ArchiveRow;
      const archiveId = row.id;

      const addPerson = db.query(
        "INSERT INTO people (archive_id, id, name, number, avatar_key) VALUES (?, ?, ?, ?, ?)",
      );
      for (const [id, person] of Object.entries(data.people ?? {})) {
        addPerson.run(archiveId, id, person.name ?? null, person.number ?? null, person.avatarKey ?? null);
      }

      const addConversation = db.query(
        `INSERT INTO conversations (archive_id, id, position, title, kind, member_count, contact_id,
           avatar_key, last_activity, message_count, preview, emoji_only, shown_on_json, reactions_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      const addMessage = db.query(
        "INSERT INTO messages (archive_id, conversation_id, id, position, body_json) VALUES (?, ?, ?, ?, ?)",
      );
      data.conversations.forEach((conversation, position) => {
        addConversation.run(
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
          input.preview(conversation),
          conversation.emojiOnly ? 1 : 0,
          conversation.shownOn ? JSON.stringify(conversation.shownOn) : null,
          conversation.reactions ? JSON.stringify(conversation.reactions) : null,
        );
        conversation.messages.forEach((message, index) => {
          addMessage.run(archiveId, conversation.id, message.id, index, JSON.stringify(message));
        });
      });

      const media = input.media ?? [];
      if (media.length > 0) {
        const targetDir = join(mediaDir, String(archiveId));
        // Fails if the folder is already there (left by an interrupted run, or restored
        // from a backup): that one isn't this archive's, so it is not written into
        mkdirSync(targetDir);
        // Only now is it ours to remove, should anything below fail
        archiveDir = targetDir;
        const addMedia = db.query(
          "INSERT INTO media (archive_id, key, path, size) VALUES (?, ?, ?, ?)",
        );
        media.forEach(({ key, file }, index) => {
          const name = storedName(index, key);
          // Never over a file that is already there
          copyFileSync(file, join(targetDir, name), constants.COPYFILE_EXCL);
          addMedia.run(archiveId, key, `${archiveId}/${name}`, statSync(file).size);
        });
      }

      return toSummary(row);
    })();
  } catch (error) {
    if (archiveDir) rmSync(archiveDir, { recursive: true, force: true });
    throw error;
  }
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
      ? db.query(`SELECT ${columns} FROM archives ${order}`).all()
      : messageId === undefined
        ? db
            .query(
              `SELECT ${columns} FROM archives
               WHERE id IN (SELECT archive_id FROM conversations WHERE id = ?) ${order}`,
            )
            .all(conversationId)
        : db
            .query(
              `SELECT ${columns} FROM archives
               WHERE id IN (SELECT archive_id FROM messages WHERE conversation_id = ? AND id = ?)
               ${order}`,
            )
            .all(conversationId, messageId)
  ) as ArchiveRow[];
  return rows.map(toSummary);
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
    .query("SELECT id, source, owner_id, label, exported_at FROM archives WHERE id = ?")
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

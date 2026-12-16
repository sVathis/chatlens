import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

/**
 * The library's database: one SQLite file in the data folder. Messages are kept in their
 * source's own format (body_json), as the viewer's adapters expect them; the server never
 * looks inside.
 */

const MIGRATIONS: string[] = [
  `
  CREATE TABLE archives (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    source      TEXT NOT NULL,
    -- What tells one account's exports from another's (a Viber owner number); NULL when
    -- the export doesn't say
    account_key TEXT,
    owner_id    TEXT NOT NULL,
    label       TEXT NOT NULL,
    exported_at TEXT NOT NULL,
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL
  );

  CREATE TABLE conversations (
    archive_id    INTEGER NOT NULL REFERENCES archives(id) ON DELETE CASCADE,
    id            TEXT NOT NULL,
    -- The archive's own order
    position      INTEGER NOT NULL,
    title         TEXT NOT NULL,
    kind          TEXT,
    member_count  INTEGER,
    contact_id    TEXT,
    avatar_key    TEXT,
    last_activity TEXT NOT NULL,
    message_count INTEGER NOT NULL,
    preview       TEXT NOT NULL,
    emoji_only    INTEGER NOT NULL DEFAULT 0,
    shown_on_json TEXT,
    reactions_json TEXT,
    PRIMARY KEY (archive_id, id)
  ) WITHOUT ROWID;
  CREATE INDEX conversations_by_id ON conversations (id);

  CREATE TABLE messages (
    archive_id      INTEGER NOT NULL,
    conversation_id TEXT NOT NULL,
    id              TEXT NOT NULL,
    -- 0 is the newest message
    position        INTEGER NOT NULL,
    body_json       TEXT NOT NULL,
    PRIMARY KEY (archive_id, conversation_id, id),
    FOREIGN KEY (archive_id, conversation_id)
      REFERENCES conversations (archive_id, id) ON DELETE CASCADE
  ) WITHOUT ROWID;
  CREATE INDEX messages_in_order ON messages (archive_id, conversation_id, position);

  CREATE TABLE people (
    archive_id INTEGER NOT NULL REFERENCES archives(id) ON DELETE CASCADE,
    id         TEXT NOT NULL,
    name       TEXT,
    number     TEXT,
    avatar_key TEXT,
    PRIMARY KEY (archive_id, id)
  ) WITHOUT ROWID;

  CREATE TABLE media (
    archive_id INTEGER NOT NULL REFERENCES archives(id) ON DELETE CASCADE,
    -- As the source's adapter names the file; comes from export data, so never a path
    key        TEXT NOT NULL,
    -- The file's place under the media folder, named by the server
    path       TEXT NOT NULL,
    size       INTEGER NOT NULL,
    PRIMARY KEY (archive_id, key)
  ) WITHOUT ROWID;
  `,
  `
  -- 'importing' while an archive's media is being copied in and its rows aren't written
  -- yet: such an archive is not listed, and one left behind by a crash is cleared away
  -- the next time the library is opened
  ALTER TABLE archives ADD COLUMN state TEXT NOT NULL DEFAULT 'ready';

  -- The import that first found a message gone from its export. The message is kept.
  ALTER TABLE messages ADD COLUMN missing_since_import INTEGER;

  -- One row for each export read into an archive
  CREATE TABLE imports (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    archive_id   INTEGER NOT NULL REFERENCES archives(id) ON DELETE CASCADE,
    -- Where the export was, relative to its source folder
    source_path  TEXT NOT NULL,
    -- The export's own date, which tells two exports of one account apart
    export_stamp TEXT NOT NULL,
    imported_at  TEXT NOT NULL,
    added        INTEGER NOT NULL,
    updated      INTEGER NOT NULL,
    unchanged    INTEGER NOT NULL,
    -- Messages the archive has that this export no longer does
    kept_missing INTEGER NOT NULL,
    -- Messages left as the archive had them, because the export's time for the same ID
    -- differs: it may not be the same message
    conflicting  INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX imports_by_archive ON imports (archive_id);

  -- What a stored file holds, to tell a changed file from the same one under its name.
  -- NULL for a file stored before this was kept: it is worked out when first needed.
  ALTER TABLE media ADD COLUMN sha256 TEXT;

  -- What the library knows about itself: its own ID, which marks the folders it makes
  CREATE TABLE settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  ) WITHOUT ROWID;

  -- Finding the archives that have a message (a link's target)
  CREATE INDEX messages_by_id ON messages (conversation_id, id);
  `,
  `
  -- Pictures the user chose for people and chats, by avatar key. A key names the same
  -- person in every archive, so a picture belongs to no archive and outlives them all.
  CREATE TABLE avatars (
    key        TEXT PRIMARY KEY,
    -- From the file's signature when it was stored, never from what the request claimed
    mime       TEXT NOT NULL,
    bytes      BLOB NOT NULL,
    updated_at TEXT NOT NULL
  ) WITHOUT ROWID;
  `,
  `
  -- A list line is worked out when an export is imported and kept. Viber's adapter used
  -- to give the exporter's own placeholder for a message it could not read; it now words
  -- it itself (viberPreview). Lines kept from before are brought in step, only where the
  -- newest message is such a one. The messages themselves are not touched.
  UPDATE conversations SET preview = 'Call or notice'
  WHERE preview = '[system message]'
    AND archive_id IN (SELECT id FROM archives WHERE source = 'viber')
    AND EXISTS (
      SELECT 1 FROM messages m
      WHERE m.archive_id = conversations.archive_id
        AND m.conversation_id = conversations.id
        AND m.position = 0
        AND json_extract(m.body_json, '$.kind') = 'system'
    );
  `,
];

/** Opens (and, the first time, creates) the database in a data folder. */
export function openDatabase(dataDir: string): Database {
  mkdirSync(dataDir, { recursive: true });
  const db = new Database(join(dataDir, "chatlens.db"), { create: true, strict: true });
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
  migrate(db);
  return db;
}

function migrate(db: Database): void {
  const { user_version: version } = db.query("PRAGMA user_version").get() as {
    user_version: number;
  };
  if (version > MIGRATIONS.length) {
    throw new Error(
      `The database is from a newer ChatLens (schema ${version}, this one knows ${MIGRATIONS.length}).`,
    );
  }
  for (let next = version; next < MIGRATIONS.length; next++) {
    db.transaction(() => {
      db.exec(MIGRATIONS[next]);
      db.exec(`PRAGMA user_version = ${next + 1}`);
    })();
  }
}

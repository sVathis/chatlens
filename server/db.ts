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

import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

/**
 * The library's database: one SQLite file in the data folder. Messages are kept in their
 * source's own format (body_json), as the viewer's adapters expect them; the server never
 * looks inside. What they say is kept beside them as text for searching (message_index),
 * worked out by those same adapters.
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
  `
  -- What each message says, as text, for searching across conversations and archives.
  -- It is worked out from the stored messages by their source's adapter (server/search.ts)
  -- and can be made again from them at any time: nothing is kept only here.
  CREATE TABLE message_index (
    id              INTEGER PRIMARY KEY,
    archive_id      INTEGER NOT NULL REFERENCES archives(id) ON DELETE CASCADE,
    conversation_id TEXT NOT NULL,
    -- The message a link opens: a record shown as part of another is under that one
    message_id      TEXT NOT NULL,
    -- Milliseconds since 1970; NULL when the message carries no time that can be read
    ts              INTEGER,
    sender_id       TEXT NOT NULL,
    -- The same person in any archive (their avatar key), else their ID in this one
    person_key      TEXT NOT NULL,
    sender_name     TEXT,
    is_owner        INTEGER NOT NULL,
    kind            TEXT NOT NULL,
    -- What the message itself says
    text            TEXT NOT NULL,
    -- What else a search finds it by: the message it quotes, its earlier wordings
    extra           TEXT NOT NULL
  );
  CREATE INDEX message_index_by_conversation ON message_index (archive_id, conversation_id, ts);
  CREATE INDEX message_index_by_person ON message_index (person_key, ts);
  CREATE INDEX message_index_by_time ON message_index (ts);

  -- The text and the extra of each row, folded (no case, no accents), by the row's id.
  -- Three letters at a time, so a search finds any part of a word, as the viewer's does.
  CREATE VIRTUAL TABLE message_fts USING fts5(folded, tokenize = 'trigram');
  CREATE TRIGGER message_index_removed AFTER DELETE ON message_index BEGIN
    DELETE FROM message_fts WHERE rowid = old.id;
  END;

  -- Which way of indexing (INDEX_VERSION) an archive's rows were made with; 0 for none.
  -- An archive that is behind is indexed again when the server starts.
  ALTER TABLE archives ADD COLUMN index_version INTEGER NOT NULL DEFAULT 0;
  `,
  `
  -- The records the viewer shows as part of another message (a Viber edit record, a Skype
  -- translation's other half), by the message they are shown in, so a link to one of them
  -- finds that message. Worked out with message_index, and made again with it.
  CREATE TABLE message_index_records (
    archive_id      INTEGER NOT NULL REFERENCES archives(id) ON DELETE CASCADE,
    conversation_id TEXT NOT NULL,
    record_id       TEXT NOT NULL,
    message_id      TEXT NOT NULL,
    PRIMARY KEY (archive_id, conversation_id, record_id)
  ) WITHOUT ROWID;
  `,
  `
  -- What an analysis made outside ChatLens says about messages (server/findings.ts): each
  -- run is one findings.json in the findings folder, read and kept here so it can be
  -- asked about. The folder is where they live: a run that is gone from it is removed
  -- here, and one that changed is read again.
  CREATE TABLE finding_runs (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    -- Its folder within the findings folder ('' for the folder itself)
    path        TEXT NOT NULL UNIQUE,
    name        TEXT NOT NULL,
    -- The file as it was when read, to tell when it has changed
    size_bytes  INTEGER NOT NULL,
    modified_at TEXT NOT NULL,
    file_hash   TEXT NOT NULL,
    imported_at TEXT NOT NULL
  );

  -- One finding: a message, and what the analysis says of it. It names its message by the
  -- IDs links use and belongs to no archive: which archive has that message is looked up
  -- when findings are asked for, so archives can come and go.
  CREATE TABLE findings (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id          INTEGER NOT NULL REFERENCES finding_runs(id) ON DELETE CASCADE,
    -- Its place in the run's file
    position        INTEGER NOT NULL,
    source          TEXT NOT NULL,
    conversation_id TEXT,
    message_id      TEXT,
    -- As the analysis gave them; the library's own are used where the message is found
    ts              INTEGER,
    sender_name     TEXT,
    category        TEXT NOT NULL,
    severity        TEXT NOT NULL,
    confidence      TEXT NOT NULL,
    quote           TEXT NOT NULL,
    quote_match     TEXT NOT NULL,
    reason          TEXT NOT NULL,
    caveat          TEXT NOT NULL
  );
  CREATE INDEX findings_by_run ON findings (run_id, position);

  -- A message by its ID alone, which is how a finding names it
  CREATE INDEX message_index_by_message ON message_index (message_id, conversation_id);
  `,
  `
  -- A run's summary.json says which conversation it was about, so a change to it is a
  -- change to the run: its size and time as they were when read, '' when it had none.
  -- A run kept before this has '' and is read again once if it has a summary.
  ALTER TABLE finding_runs ADD COLUMN summary_stamp TEXT NOT NULL DEFAULT '';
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

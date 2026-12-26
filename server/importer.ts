import { randomUUID } from "node:crypto";
import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { ChatConversation, ChatExport, Reaction } from "../src/model/chat";
import { getSource } from "../src/sources";
import { cleanDisplayName } from "../src/sources/skype/displayName";
import {
  isSkypeJson,
  normalizeSkypeExport,
  toChatExport as skypeToChatExport,
} from "../src/sources/skype/load";
import { isoTime } from "../src/sources/viber/text";
import { fromViberJson, isViberJson, mediaKey, normalizeNumber } from "../src/sources/viber/load";
import {
  checkTimestamps,
  mediaKeysOf,
  mergeConversation,
  type MergedConversation,
} from "../src/sources/viber/merge";
import type { ViberExport, ViberMsg } from "../src/sources/viber/types";
import type { ImportPreview, ImportRefusal, ImportResult } from "../src/storage/types";
import {
  ensureMediaDir,
  copyMedia,
  discard,
  hashFile,
  insertConversation,
  insertMessages,
  listArchives,
  recordImport,
  storeArchive,
  upsertPeople,
  type CopiedMedia,
  type ImportCounts,
  type Library,
  type MediaToStore,
} from "./library";
import { indexArchive } from "./search";
import { resolveExport, type SourceRoots } from "./sources";

/** Thrown for what the user can be told and act on; anything else is a fault. */
export class ImportError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

/** An export read from a source folder, ready to store. */
interface LoadedExport {
  source: "skype" | "viber";
  /** Its folder, from the source folder. */
  path: string;
  /** What it held when it was read (see fingerprint): a changed export is another version. */
  version: string;
  data: Omit<ChatExport, "mediaFiles">;
  media: MediaToStore[];
  /** What tells this account's exports from another's; null when the export doesn't say. */
  accountKey: string | null;
  /** The export's own date. */
  stamp: string;
  label: string;
}

/**
 * Every regular file under a folder, with its path from that folder. Nothing is reached
 * through a link: not the folder itself, not a folder inside it, not a file. A link could
 * lead out of the source folder, and what it leads to would end up served by the library.
 */
function filesUnder(dir: string, prefix = ""): { relative: string; file: string }[] {
  let isFolder = false;
  try {
    isFolder = lstatSync(dir).isDirectory();
  } catch {
    // Not there
  }
  if (!isFolder) return [];

  const found: { relative: string; file: string }[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) found.push(...filesUnder(join(dir, entry.name), relative));
    else if (entry.isFile()) found.push({ relative, file: join(dir, entry.name) });
  }
  return found;
}

const sha256 = (text: string) => new Bun.CryptoHasher("sha256").update(text).digest("hex");

/** The export's file, parsed, and the hash of exactly the text that was parsed. */
async function readJson(file: string): Promise<{ parsed: unknown; hash: string }> {
  const text = await Bun.file(file).text();
  try {
    return { parsed: JSON.parse(text), hash: sha256(text) };
  } catch (error) {
    throw new ImportError(
      `The export's file couldn't be read as JSON (${error instanceof Error ? error.message : "unknown error"}).`,
    );
  }
}

/**
 * What identifies one version of an export: what its file says, and which media files it
 * has. A media file is told by its key, size and time of writing, so that one added,
 * removed or replaced shows; its bytes are not read for this (an export can hold
 * gigabytes, and this is worked out for every preview and again for every import).
 */
function fingerprint(jsonHash: string, media: MediaToStore[]): string {
  const manifest = media
    .map(({ key, file }) => {
      const stat = lstatSync(file);
      return `${key}\n${stat.size}\n${stat.mtimeMs}`;
    })
    .sort();
  return sha256(JSON.stringify([jsonHash, manifest]));
}

const day = (iso: string) => (/^\d{4}-\d{2}-\d{2}/.test(iso) ? iso.slice(0, 10) : "");

async function loadSkype(dir: string): Promise<Omit<LoadedExport, "path">> {
  const { parsed, hash } = await readJson(join(dir, "messages.json"));
  if (!isSkypeJson(parsed)) throw new ImportError("messages.json is not a Skype export.");
  const raw = normalizeSkypeExport(parsed);
  const data = skypeToChatExport(raw);

  // Skype keeps attachments flat in media/, and names them by the IDs messages carry
  const media = filesUnder(join(dir, "media"))
    .filter(({ relative }) => !relative.includes("/"))
    .map(({ relative, file }) => ({ key: relative, file }));

  const who = cleanDisplayName(raw.userId) ?? raw.userId;
  return {
    source: "skype",
    version: fingerprint(hash, media),
    data,
    media,
    accountKey: raw.userId || null,
    stamp: raw.exportDate ?? "",
    label: ["Skype", who, day(raw.exportDate ?? "")].filter(Boolean).join(" · "),
  };
}

async function loadViber(dir: string): Promise<Omit<LoadedExport, "path">> {
  const { parsed, hash } = await readJson(join(dir, "viber_export.json"));
  if (!isViberJson(parsed)) throw new ImportError("viber_export.json is not a ViberPC-Export file.");
  const raw = parsed as ViberExport;
  let data: ChatExport;
  try {
    data = fromViberJson(parsed);
  } catch (error) {
    throw new ImportError(error instanceof Error ? error.message : "The Viber export couldn't be read.");
  }

  // Media is named by its path in the export folder, as the JSON names it
  const media = filesUnder(join(dir, "media"), "media").map(({ relative, file }) => ({
    key: mediaKey(relative),
    file,
  }));

  const number = normalizeNumber(raw.self?.number);
  const who = raw.self?.name?.trim() || number || "unknown account";
  return {
    source: "viber",
    version: fingerprint(hash, media),
    data,
    media,
    accountKey: number ?? null,
    stamp: raw.exportedAt ?? "",
    label: `Viber · ${who}`,
  };
}

async function load(roots: SourceRoots, source: string, path: string): Promise<LoadedExport> {
  const found = resolveExport(roots, source, path);
  if (!found) throw new ImportError("There is no such export in the source folder.", 404);
  const loaded = found.source === "skype" ? await loadSkype(found.dir) : await loadViber(found.dir);
  return { ...loaded, path };
}

const messageCount = (data: Pick<ChatExport, "conversations">) =>
  data.conversations.reduce((sum, conversation) => sum + conversation.messages.length, 0);

/** The archive a Skype export is already in: same account, same export date. */
function findSameSkypeExport(library: Library, loaded: LoadedExport): number | null {
  if (!loaded.accountKey || !loaded.stamp) return null;
  const row = library.db
    .query(
      `SELECT a.id FROM archives a JOIN imports i ON i.archive_id = a.id
       WHERE a.state = 'ready' AND a.source = 'skype' AND a.account_key = ? AND i.export_stamp = ?
       LIMIT 1`,
    )
    .get(loaded.accountKey, loaded.stamp) as { id: number } | null;
  return row?.id ?? null;
}

/** The archive a Viber account's exports are merged into, by the owner's number. */
function findViberArchive(library: Library, loaded: LoadedExport): { id: number; exportedAt: string } | null {
  if (!loaded.accountKey) return null;
  const row = library.db
    .query(
      `SELECT id, exported_at FROM archives WHERE state = 'ready' AND source = 'viber' AND account_key = ?
       ORDER BY updated_at DESC, id DESC LIMIT 1`,
    )
    .get(loaded.accountKey) as { id: number; exported_at: string } | null;
  return row ? { id: row.id, exportedAt: row.exported_at } : null;
}

interface StoredConversation {
  position: number;
  messages: ViberMsg[];
  reactions?: Record<string, Reaction[]>;
  /** The import that first found each missing message gone. */
  missingSince: Map<string, number>;
}

function readStoredConversations(library: Library, archiveId: number): Map<string, StoredConversation> {
  const stored = new Map<string, StoredConversation>();
  const conversations = library.db
    .query("SELECT id, position, reactions_json FROM conversations WHERE archive_id = ?")
    .all(archiveId) as { id: string; position: number; reactions_json: string | null }[];
  for (const row of conversations) {
    stored.set(row.id, {
      position: row.position,
      messages: [],
      ...(row.reactions_json ? { reactions: JSON.parse(row.reactions_json) } : {}),
      missingSince: new Map(),
    });
  }
  const messages = library.db
    .query(
      `SELECT conversation_id, id, body_json, missing_since_import FROM messages
       WHERE archive_id = ? ORDER BY conversation_id, position`,
    )
    .all(archiveId) as { conversation_id: string; id: string; body_json: string; missing_since_import: number | null }[];
  for (const row of messages) {
    const conversation = stored.get(row.conversation_id);
    if (!conversation) continue;
    conversation.messages.push(JSON.parse(row.body_json) as ViberMsg);
    if (row.missing_since_import !== null) conversation.missingSince.set(row.id, row.missing_since_import);
  }
  return stored;
}

/** What merging an export into an archive would do, worked out without writing anything. */
interface MergePlan {
  archiveId: number;
  stored: Map<string, StoredConversation>;
  /** By conversation ID, for the conversations the export has. */
  merged: Map<string, MergedConversation>;
  counts: ImportCounts;
  check: { overlapping: number; mismatched: number; safe: boolean };
  /** Media the export brings that the archive should take: new, or a changed file. */
  mediaToCopy: MediaToStore[];
  /** Of those, the keys the archive already has a file for. */
  replacedKeys: Set<string>;
}

async function planMerge(library: Library, archiveId: number, loaded: LoadedExport): Promise<MergePlan> {
  const stored = readStoredConversations(library, archiveId);
  const check = checkTimestamps((id) => stored.get(id)?.messages, loaded.data.conversations);

  const merged = new Map<string, MergedConversation>();
  const counts: ImportCounts = { added: 0, updated: 0, unchanged: 0, keptMissing: 0, conflicting: 0 };
  const protectedMedia = new Set<string>();
  for (const conversation of loaded.data.conversations) {
    const result = mergeConversation(stored.get(conversation.id), {
      messages: conversation.messages as ViberMsg[],
      reactions: conversation.reactions,
    });
    merged.set(conversation.id, result);
    counts.added += result.added;
    counts.updated += result.updated;
    counts.unchanged += result.unchanged;
    counts.keptMissing += result.missing.length;
    counts.conflicting += result.conflicting.length;
    for (const key of result.protectedMedia) protectedMedia.add(key);
  }
  // A chat the export no longer has at all is kept whole, its media with it
  for (const [id, conversation] of stored) {
    if (merged.has(id)) continue;
    counts.keptMissing += conversation.messages.length;
    for (const message of conversation.messages) {
      for (const key of mediaKeysOf(message)) protectedMedia.add(key);
    }
  }

  const have = new Map(
    (
      library.db.query("SELECT key, path, size, sha256 FROM media WHERE archive_id = ?").all(archiveId) as {
        key: string;
        path: string;
        size: number;
        sha256: string | null;
      }[]
    ).map((row) => [row.key, row]),
  );
  const mediaToCopy: MediaToStore[] = [];
  const replacedKeys = new Set<string>();
  for (const item of loaded.media) {
    const held = have.get(item.key);
    if (!held) {
      mediaToCopy.push(item);
      continue;
    }
    // The archive's file is one that must stay, whatever the export has under its name
    if (protectedMedia.has(item.key)) continue;
    // The same name with other contents is the newer export's file. Size tells most
    // changes at once; two files of one size are told apart by what is in them
    const changed =
      Bun.file(item.file).size !== held.size ||
      (await hashFile(item.file)) !== (held.sha256 ?? (await hashFile(join(library.mediaDir, held.path))));
    if (changed) {
      mediaToCopy.push(item);
      replacedKeys.add(item.key);
    }
  }

  return { archiveId, stored, merged, counts, check, mediaToCopy, replacedKeys };
}

/** What importing an export comes to, given what the library holds now. */
type Decision =
  | { action: "new" }
  | { action: "already-imported"; archiveId: number }
  | { action: "merge"; archiveId: number; plan: MergePlan }
  | { action: "refused"; archiveId: number; refusal: ImportRefusal };

const time = (iso: string) => (iso ? new Date(iso).getTime() : NaN);

async function decide(library: Library, loaded: LoadedExport): Promise<Decision> {
  if (loaded.source === "skype") {
    const same = findSameSkypeExport(library, loaded);
    return same === null ? { action: "new" } : { action: "already-imported", archiveId: same };
  }

  const archive = findViberArchive(library, loaded);
  if (!archive) return { action: "new" };
  const archiveId = archive.id;

  // A merge takes the incoming export for the newer one: its version of a message, its
  // names, and its word on what is gone. An older export would undo what the archive has
  // since learned, so the order must be known, and must be this one
  const [incoming, held] = [time(loaded.stamp), time(archive.exportedAt)];
  if (Number.isNaN(incoming) || Number.isNaN(held)) {
    return { action: "refused", archiveId, refusal: { reason: "undated" } };
  }
  if (incoming < held) {
    return {
      action: "refused",
      archiveId,
      refusal: { reason: "older", exportedAt: loaded.stamp, archiveExportedAt: archive.exportedAt },
    };
  }

  const plan = await planMerge(library, archiveId, loaded);
  const { overlapping, mismatched } = plan.check;
  return plan.check.safe
    ? { action: "merge", archiveId, plan }
    : { action: "refused", archiveId, refusal: { reason: "renumbered", overlapping, mismatched } };
}

/**
 * Stands for one decision about one version of one export against one state of its target
 * archive. The preview hands it out; the import must bring it back, and is only carried
 * out if working the decision out again gives the same token.
 */
function tokenFor(library: Library, loaded: LoadedExport, decision: Decision): string {
  let revision: string | null = null;
  if ("archiveId" in decision) {
    const row = library.db
      .query(
        `SELECT a.updated_at, (SELECT max(id) FROM imports WHERE archive_id = a.id) AS last_import
         FROM archives a WHERE a.id = ?`,
      )
      .get(decision.archiveId) as { updated_at: string; last_import: number | null } | null;
    revision = row ? `${row.updated_at}:${row.last_import ?? 0}` : "gone";
  }
  return new Bun.CryptoHasher("sha256")
    .update(
      JSON.stringify([
        loaded.source,
        loaded.path,
        loaded.version,
        decision.action,
        "archiveId" in decision ? decision.archiveId : null,
        revision,
        "refusal" in decision ? decision.refusal.reason : null,
      ]),
    )
    .digest("hex");
}

/**
 * Says what importing an export would do. Nothing is written. It takes its turn among the
 * changes to the library, so no import can land while it is being worked out: its counts
 * and its token describe one and the same state of the archive.
 */
export function previewImport(
  library: Library,
  roots: SourceRoots,
  source: string,
  path: string,
): Promise<ImportPreview> {
  return library.exclusive(() => describeImport(library, roots, source, path));
}

async function describeImport(
  library: Library,
  roots: SourceRoots,
  source: string,
  path: string,
): Promise<ImportPreview> {
  const loaded = await load(roots, source, path);
  const decision = await decide(library, loaded);
  return {
    source: loaded.source,
    path,
    label: loaded.label,
    exportedAt: loaded.stamp,
    conversations: loaded.data.conversations.length,
    messages: messageCount(loaded.data),
    mediaFiles: loaded.media.length,
    action: decision.action,
    ...("archiveId" in decision ? { archiveId: String(decision.archiveId) } : {}),
    ...(decision.action === "merge" ? { counts: decision.plan.counts } : {}),
    ...(decision.action === "refused" ? { refusal: decision.refusal } : {}),
    token: tokenFor(library, loaded, decision),
  };
}

const summaryOf = (library: Library, archiveId: number) =>
  listArchives(library).find((archive) => archive.id === String(archiveId))!;

async function storeNew(library: Library, loaded: LoadedExport, accountKey: string | null) {
  const source = getSource(loaded.source);
  return storeArchive(library, {
    data: loaded.data,
    label: loaded.label,
    accountKey,
    media: loaded.media,
    preview: (conversation) => source.preview(conversation.messages, loaded.data.ownerId),
    importRecord: { sourcePath: loaded.path, exportStamp: loaded.stamp },
  });
}

/**
 * Writes a merge: the new media first (the long part), then every row in one transaction.
 * If anything fails, the archive is as it was and the files copied for it are removed.
 */
async function applyMerge(library: Library, loaded: LoadedExport, plan: MergePlan): Promise<void> {
  const { db, mediaDir } = library;
  const { archiveId } = plan;
  const source = getSource(loaded.source);
  const copied: CopiedMedia[] = [];
  const replacedFiles: string[] = [];

  try {
    if (plan.mediaToCopy.length > 0) {
      // The archive's own folder, made now if it had no media before
      ensureMediaDir(library, archiveId);
      // Names no other attempt has: one that died half-way can't be in this one's way
      const attempt = randomUUID().replaceAll("-", "").slice(0, 12);
      await copyMedia(library, archiveId, plan.mediaToCopy, `m${attempt}-`, copied);
    }

    db.transaction(() => {
      const importId = recordImport(
        db,
        archiveId,
        { sourcePath: loaded.path, exportStamp: loaded.stamp },
        plan.counts,
      );
      upsertPeople(db, archiveId, loaded.data.people);

      let nextPosition = Math.max(-1, ...[...plan.stored.values()].map((c) => c.position)) + 1;
      for (const conversation of loaded.data.conversations) {
        const merged = plan.merged.get(conversation.id)!;
        const before = plan.stored.get(conversation.id);
        const missing = new Set(merged.missing);
        const conflicting = new Set(merged.conflicting);
        // A message found gone before keeps the import that first found it so. One the
        // export has another message in place of hasn't come back either: its note stays
        const missingSince = (id: string) =>
          missing.has(id)
            ? (before?.missingSince.get(id) ?? importId)
            : conflicting.has(id)
              ? (before?.missingSince.get(id) ?? null)
              : null;
        const whole: ChatConversation = {
          ...conversation,
          messages: merged.messages,
          reactions: merged.reactions,
          // The newest message may be one the newer export no longer has
          lastActivity: merged.messages[0] ? isoTime(merged.messages[0].timestamp) : "",
        };
        const preview = source.preview(whole.messages, loaded.data.ownerId);

        if (!before) {
          insertConversation(db, archiveId, nextPosition++, whole, preview, missingSince);
          continue;
        }
        // Title, kind and the rest as the newer export has them
        db.query(
          `UPDATE conversations SET title = ?, kind = ?, member_count = ?, contact_id = ?, avatar_key = ?,
             last_activity = ?, message_count = ?, preview = ?, reactions_json = ?
           WHERE archive_id = ? AND id = ?`,
        ).run(
          whole.title,
          whole.kind ?? null,
          whole.memberCount ?? null,
          whole.contactId ?? null,
          whole.avatarKey ?? null,
          whole.lastActivity,
          whole.messages.length,
          preview,
          whole.reactions ? JSON.stringify(whole.reactions) : null,
          archiveId,
          whole.id,
        );
        db.query("DELETE FROM messages WHERE archive_id = ? AND conversation_id = ?").run(archiveId, whole.id);
        insertMessages(db, archiveId, whole, missingSince);
      }

      // Chats the export no longer has: every message of theirs is kept, and marked
      for (const id of plan.stored.keys()) {
        if (plan.merged.has(id)) continue;
        db.query(
          `UPDATE messages SET missing_since_import = ?
           WHERE archive_id = ? AND conversation_id = ? AND missing_since_import IS NULL`,
        ).run(importId, archiveId, id);
      }

      const pathOf = db.query("SELECT path FROM media WHERE archive_id = ? AND key = ?");
      const putMedia = db.query(
        `INSERT INTO media (archive_id, key, path, size, sha256) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (archive_id, key) DO UPDATE SET
           path = excluded.path, size = excluded.size, sha256 = excluded.sha256`,
      );
      for (const file of copied) {
        if (plan.replacedKeys.has(file.key)) {
          const old = pathOf.get(archiveId, file.key) as { path: string } | null;
          if (old) replacedFiles.push(old.path);
        }
        putMedia.run(archiveId, file.key, file.path, file.size, file.sha256);
      }

      db.query("UPDATE archives SET label = ?, owner_id = ?, exported_at = ?, updated_at = ? WHERE id = ?").run(
        loaded.label,
        loaded.data.ownerId,
        loaded.stamp,
        new Date().toISOString(),
        archiveId,
      );

      // The archive's messages are not what they were: neither is what a search finds
      indexArchive(db, archiveId);
    })();
  } catch (error) {
    // Nothing was written: take back what was copied for it
    for (const file of copied) discard(join(mediaDir, file.path));
    throw error;
  }

  // The merge is in. The files it replaced are let go of now that no row points at them;
  // should that fail, the merge still stands, and they are cleared when the library opens
  for (const path of replacedFiles) discard(join(mediaDir, path));
}

function refusalMessage(refusal: ImportRefusal): string {
  const tail = " Nothing was changed. It can be stored as a separate archive instead.";
  if (refusal.reason === "older") {
    return (
      `This export (${refusal.exportedAt}) is older than what the archive already has ` +
      `(${refusal.archiveExportedAt}): adding it would undo newer edits.` + tail
    );
  }
  if (refusal.reason === "undated") {
    return "The export, or the archive, doesn't say when it was made, so it can't be told which is newer." + tail;
  }
  return (
    `This export doesn't match the archive: ${refusal.mismatched} of the ${refusal.overlapping} ` +
    "messages both have carry different times, so the same IDs name different messages." + tail
  );
}

/**
 * Imports an export from a source folder: a new archive, or for a Viber account that has
 * one, a merge into it. `separate` stores a Viber export on its own instead (offered when
 * a merge is refused); that archive is never merged into. One import runs at a time: a
 * second one waits for the first, and then sees what the first left.
 *
 * `token` is the preview's (see tokenFor). Whatever the API is asked must carry one; if the
 * export, the library or the outcome is no longer what the preview described, nothing is
 * done and a new preview is needed.
 */
export function runImport(
  library: Library,
  roots: SourceRoots,
  source: string,
  path: string,
  options: { separate?: boolean; token?: string } = {},
): Promise<ImportResult> {
  return library.exclusive(async () => {
    const loaded = await load(roots, source, path);
    const decision = await decide(library, loaded);

    if (options.token !== undefined && options.token !== tokenFor(library, loaded, decision)) {
      throw new ImportError(
        "The export or the library has changed since this import was previewed. " +
          "Nothing was changed. Look at the preview again before importing.",
        409,
      );
    }

    if (decision.action === "already-imported") {
      return { action: "already-imported", archive: summaryOf(library, decision.archiveId) };
    }
    // On its own by choice: without an account key, nothing is merged into it later
    if (options.separate && loaded.source === "viber") {
      return { action: "new", archive: await storeNew(library, loaded, null) };
    }
    if (decision.action === "new") {
      return { action: "new", archive: await storeNew(library, loaded, loaded.accountKey) };
    }
    if (decision.action === "refused") throw new ImportError(refusalMessage(decision.refusal), 409);

    await applyMerge(library, loaded, decision.plan);
    return {
      action: "merge",
      archive: summaryOf(library, decision.archiveId),
      counts: decision.plan.counts,
    };
  });
}

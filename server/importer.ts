import { existsSync, readdirSync, rmSync, mkdirSync } from "node:fs";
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
import { checkTimestamps, mergeConversation, type MergedConversation } from "../src/sources/viber/merge";
import type { ViberExport, ViberMsg } from "../src/sources/viber/types";
import type { ImportPreview, ImportResult } from "../src/storage/types";
import {
  copyMedia,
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
  data: Omit<ChatExport, "mediaFiles">;
  media: MediaToStore[];
  /** What tells this account's exports from another's; null when the export doesn't say. */
  accountKey: string | null;
  /** The export's own date. */
  stamp: string;
  label: string;
}

/** Every regular file under a folder, with its path from that folder. Links are not followed. */
function filesUnder(dir: string, prefix = ""): { relative: string; file: string }[] {
  if (!existsSync(dir)) return [];
  const found: { relative: string; file: string }[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) found.push(...filesUnder(join(dir, entry.name), relative));
    else if (entry.isFile()) found.push({ relative, file: join(dir, entry.name) });
  }
  return found;
}

async function readJson(file: string): Promise<unknown> {
  try {
    return JSON.parse(await Bun.file(file).text());
  } catch (error) {
    throw new ImportError(
      `The export's file couldn't be read as JSON (${error instanceof Error ? error.message : "unknown error"}).`,
    );
  }
}

const day = (iso: string) => (/^\d{4}-\d{2}-\d{2}/.test(iso) ? iso.slice(0, 10) : "");

async function loadSkype(dir: string): Promise<LoadedExport> {
  const parsed = await readJson(join(dir, "messages.json"));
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
    data,
    media,
    accountKey: raw.userId || null,
    stamp: raw.exportDate ?? "",
    label: ["Skype", who, day(raw.exportDate ?? "")].filter(Boolean).join(" · "),
  };
}

async function loadViber(dir: string): Promise<LoadedExport> {
  const parsed = await readJson(join(dir, "viber_export.json"));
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
    data,
    media,
    accountKey: number ?? null,
    stamp: raw.exportedAt ?? "",
    label: `Viber · ${who}`,
  };
}

async function load(roots: SourceRoots, source: string, path: string): Promise<LoadedExport & { path: string }> {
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
function findViberArchive(library: Library, loaded: LoadedExport): number | null {
  if (!loaded.accountKey) return null;
  const row = library.db
    .query(
      `SELECT id FROM archives WHERE state = 'ready' AND source = 'viber' AND account_key = ?
       ORDER BY updated_at DESC, id DESC LIMIT 1`,
    )
    .get(loaded.accountKey) as { id: number } | null;
  return row?.id ?? null;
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

function planMerge(library: Library, archiveId: number, loaded: LoadedExport): MergePlan {
  const stored = readStoredConversations(library, archiveId);
  const check = checkTimestamps((id) => stored.get(id)?.messages, loaded.data.conversations);

  const merged = new Map<string, MergedConversation>();
  const counts: ImportCounts = { added: 0, updated: 0, unchanged: 0, keptMissing: 0 };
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
    for (const key of result.protectedMedia) protectedMedia.add(key);
  }
  // A chat the export no longer has at all is kept whole
  for (const [id, conversation] of stored) {
    if (!merged.has(id)) counts.keptMissing += conversation.messages.length;
  }

  const have = new Map(
    (library.db.query("SELECT key, size FROM media WHERE archive_id = ?").all(archiveId) as { key: string; size: number }[]).map(
      (row) => [row.key, row.size],
    ),
  );
  const mediaToCopy: MediaToStore[] = [];
  const replacedKeys = new Set<string>();
  for (const item of loaded.media) {
    const size = have.get(item.key);
    if (size === undefined) {
      mediaToCopy.push(item);
    } else if (!protectedMedia.has(item.key) && Bun.file(item.file).size !== size) {
      // The same name with other contents: the newer export's file, unless the archive's
      // is one that must stay
      mediaToCopy.push(item);
      replacedKeys.add(item.key);
    }
  }

  return { archiveId, stored, merged, counts, check, mediaToCopy, replacedKeys };
}

/** Says what importing an export would do. Nothing is written. */
export async function previewImport(
  library: Library,
  roots: SourceRoots,
  source: string,
  path: string,
): Promise<ImportPreview> {
  const loaded = await load(roots, source, path);
  const base = {
    source: loaded.source,
    path,
    label: loaded.label,
    exportedAt: loaded.stamp,
    conversations: loaded.data.conversations.length,
    messages: messageCount(loaded.data),
    mediaFiles: loaded.media.length,
  };

  if (loaded.source === "skype") {
    const same = findSameSkypeExport(library, loaded);
    return same === null
      ? { ...base, action: "new" }
      : { ...base, action: "already-imported", archiveId: String(same) };
  }

  const archiveId = findViberArchive(library, loaded);
  if (archiveId === null) return { ...base, action: "new" };
  const plan = planMerge(library, archiveId, loaded);
  const { overlapping, mismatched } = plan.check;
  return plan.check.safe
    ? { ...base, action: "merge", archiveId: String(archiveId), counts: plan.counts }
    : { ...base, action: "refused", archiveId: String(archiveId), refusal: { overlapping, mismatched } };
}

const summaryOf = (library: Library, archiveId: number) =>
  listArchives(library).find((archive) => archive.id === String(archiveId))!;

async function storeNew(library: Library, loaded: LoadedExport & { path: string }, accountKey: string | null) {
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
async function applyMerge(
  library: Library,
  loaded: LoadedExport & { path: string },
  plan: MergePlan,
): Promise<void> {
  const { db, mediaDir } = library;
  const { archiveId } = plan;
  const source = getSource(loaded.source);
  const copied: CopiedMedia[] = [];
  const replacedFiles: string[] = [];

  try {
    if (plan.mediaToCopy.length > 0) {
      mkdirSync(join(mediaDir, String(archiveId)), { recursive: true });
      // Each import's files get names of their own, so none meets an earlier one's
      const { n } = db.query("SELECT count(*) AS n FROM imports WHERE archive_id = ?").get(archiveId) as { n: number };
      await copyMedia(library, archiveId, plan.mediaToCopy, `i${(n + 1).toString(36)}-`, copied);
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
        // A message found gone before keeps the import that first found it so
        const missingSince = (id: string) =>
          missing.has(id) ? (before?.missingSince.get(id) ?? importId) : null;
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
        `INSERT INTO media (archive_id, key, path, size) VALUES (?, ?, ?, ?)
         ON CONFLICT (archive_id, key) DO UPDATE SET path = excluded.path, size = excluded.size`,
      );
      for (const file of copied) {
        if (plan.replacedKeys.has(file.key)) {
          const old = pathOf.get(archiveId, file.key) as { path: string } | null;
          if (old) replacedFiles.push(old.path);
        }
        putMedia.run(archiveId, file.key, file.path, file.size);
      }

      db.query("UPDATE archives SET label = ?, owner_id = ?, exported_at = ?, updated_at = ? WHERE id = ?").run(
        loaded.label,
        loaded.data.ownerId,
        loaded.stamp,
        new Date().toISOString(),
        archiveId,
      );
    })();
  } catch (error) {
    for (const file of copied) rmSync(join(mediaDir, file.path), { force: true });
    throw error;
  }

  // Only now that the rows point at the new files are the ones they replaced let go of
  for (const path of replacedFiles) rmSync(join(mediaDir, path), { force: true });
}

/**
 * Imports an export from a source folder: a new archive, or for a Viber account that has
 * one, a merge into it. `separate` stores a Viber export on its own instead (offered when
 * a merge is refused); that archive is never merged into. One import runs at a time: a
 * second one waits for the first, and then sees what the first left.
 */
export function runImport(
  library: Library,
  roots: SourceRoots,
  source: string,
  path: string,
  options: { separate?: boolean } = {},
): Promise<ImportResult> {
  return library.exclusive(async () => {
    const loaded = await load(roots, source, path);

    if (loaded.source === "skype") {
      const same = findSameSkypeExport(library, loaded);
      if (same !== null) {
        return { action: "already-imported", archive: summaryOf(library, same) };
      }
      return { action: "new", archive: await storeNew(library, loaded, loaded.accountKey) };
    }

    const archiveId = options.separate ? null : findViberArchive(library, loaded);
    if (archiveId === null) {
      // On its own by choice: without an account key, nothing is merged into it later
      const archive = await storeNew(library, loaded, options.separate ? null : loaded.accountKey);
      return { action: "new", archive };
    }

    const plan = planMerge(library, archiveId, loaded);
    if (!plan.check.safe) {
      throw new ImportError(
        `This export doesn't match the archive: ${plan.check.mismatched} of the ${plan.check.overlapping} ` +
          "messages both have carry different times, so the same IDs name different messages. " +
          "Nothing was changed. It can be stored as a separate archive instead.",
        409,
      );
    }
    await applyMerge(library, loaded, plan);
    return { action: "merge", archive: summaryOf(library, archiveId), counts: plan.counts };
  });
}

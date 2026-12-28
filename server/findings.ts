import type { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { basename, join, relative, resolve, sep } from "node:path";
import { CONVERSATION_ID_PARAM } from "../src/constants/deepLink";
import type { Library } from "./library";
import { behind, comparable, linkTo } from "./search";

/**
 * Findings: what an analysis made outside ChatLens says about messages.
 *
 * ChatLens judges nothing itself. A separate tool (chatlens-analysis) reads one
 * conversation and writes a findings.json: a list of messages, each with a category, a
 * severity, the words it is about and the reason given. This module reads those files
 * from one folder (CHATLENS_FINDINGS, only ever read) into the library, so they can be
 * asked for across runs, and by who wrote the message.
 *
 * A finding names its message by the IDs ChatLens' links carry. Which archive holds that
 * message is looked up when findings are asked for, not when they are read: archives are
 * imported, merged and removed, and a finding stays right through all of it.
 *
 * The labels are the analysis' own. They are indications for a person to check against
 * the message and what was said around it, not statements of fact.
 */

/** The file that makes a folder an analysis run. */
export const FINDINGS_FILE = "findings.json";
/** Beside it, optional: says which conversation the run was about. */
const SUMMARY_FILE = "summary.json";
/** A run is the findings folder itself, or a folder up to this many levels inside it. */
const MAX_DEPTH = 2;
/** A findings file longer than this isn't read. */
export const MAX_FILE_BYTES = 64 * 1024 * 1024;
/** No more than this many findings are kept from one run. */
export const MAX_RUN_FINDINGS = 100_000;

const MAX_TEXT = 4000;
const MAX_LABEL = 64;
const MAX_ID = 512;

export const SEVERITIES = ["high", "medium", "low"];
export const CONFIDENCES = ["high", "medium", "low"];
/** The order to read categories in, from those that most need a look to the mildest. */
export const CATEGORIES = [
  "threat",
  "direct_insult",
  "personal_accusation",
  "belittling",
  "hostile_criticism",
  "sarcasm",
  "other",
];

interface RunFile {
  /** Its folder within the findings folder, with "/" between names; "" for the folder itself. */
  path: string;
  name: string;
  dir: string;
  sizeBytes: number;
  modifiedAt: string;
  /** Its summary.json's size and time, or "" when it has none: a change to it is a change to the run. */
  summaryStamp: string;
}

interface FoundRuns {
  runs: RunFile[];
  /**
   * Folders (as RunFile.path) that couldn't be looked into. What lies inside them isn't
   * known, so the runs kept from there are not taken for gone.
   */
  unreadable: string[];
}

/** Whether an error says that the thing isn't there, rather than that it couldn't be read. */
const isMissing = (error: unknown) => {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
};

/** A file's size and time when it is a plain file, else "". */
function stampOf(file: string): string {
  try {
    const stat = lstatSync(file);
    return stat.isFile() ? `${stat.size}:${stat.mtime.toISOString()}` : "";
  } catch {
    return "";
  }
}

function findRuns(root: string): FoundRuns {
  const runs: RunFile[] = [];
  const unreadable: string[] = [];
  const pathOf = (dir: string) => relative(root, dir).split(sep).join("/");
  const visit = (dir: string, depth: number) => {
    try {
      // The file itself, not what a link by its name points at
      const stat = lstatSync(join(dir, FINDINGS_FILE));
      if (stat.isFile()) {
        const path = pathOf(dir);
        runs.push({
          path,
          name: path === "" ? basename(root) : path,
          dir,
          sizeBytes: stat.size,
          modifiedAt: stat.mtime.toISOString(),
          summaryStamp: stampOf(join(dir, SUMMARY_FILE)),
        });
        // A run's own folders (its batches) aren't looked into for more runs
        return;
      }
    } catch (error) {
      // No findings here, unless the folder couldn't be read to tell
      if (!isMissing(error)) {
        unreadable.push(pathOf(dir));
        return;
      }
    }
    if (depth >= MAX_DEPTH) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch (error) {
      // A folder that went away has no runs; one that can't be read may still have some
      if (!isMissing(error)) unreadable.push(pathOf(dir));
      return;
    }
    // Real folders only: a link could lead out of the findings folder
    for (const entry of entries) {
      if (entry.isDirectory() && !entry.name.startsWith(".")) visit(join(dir, entry.name), depth + 1);
    }
  };
  visit(root, 0);
  return { runs: runs.sort((a, b) => a.path.localeCompare(b.path)), unreadable };
}

/** Whether a run's path is a folder that couldn't be read, or inside one. */
const isWithin = (path: string, folders: string[]) =>
  folders.some((folder) => folder === "" || path === folder || path.startsWith(`${folder}/`));

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A field as text: "" when it isn't there, cut to a length, whole characters only. */
function textOf(item: Record<string, unknown>, name: string, max: number): string {
  const value = item[name];
  const text = typeof value === "string" ? value : typeof value === "number" ? String(value) : "";
  return text.length > max ? text.slice(0, max).replace(/[\ud800-\udbff]$/, "") : text;
}

const labelOf = (item: Record<string, unknown>, name: string) =>
  textOf(item, name, MAX_LABEL).trim().toLowerCase();

/** The conversation a ChatLens link opens, or "". */
function conversationOfLink(link: string): string {
  if (link === "") return "";
  try {
    const id = new URLSearchParams(new URL(link).hash.slice(1)).get(CONVERSATION_ID_PARAM) ?? "";
    return id.length > MAX_ID ? "" : id;
  } catch {
    return "";
  }
}

/** A time the analysis wrote (an ISO time), in milliseconds, or null. */
function timeOf(text: string): number | null {
  const time = /^\d{4}-\d{2}-\d{2}/.test(text) ? Date.parse(text) : NaN;
  return Number.isNaN(time) ? null : time;
}

interface ParsedFinding {
  source: string;
  conversationId: string | null;
  messageId: string | null;
  ts: number | null;
  senderName: string | null;
  category: string;
  severity: string;
  confidence: string;
  quote: string;
  quoteMatch: string;
  reason: string;
  caveat: string;
}

// The field that holds a message's own ID says which source the finding is about
const ID_FIELDS: [field: string, source: string][] = [
  ["viber_id", "viber"],
  ["skype_id", "skype"],
  ["gmail_message_id", "gmail"],
];

function parseFinding(item: Record<string, unknown>, runConversation: string): ParsedFinding {
  const idField = ID_FIELDS.find(([field]) => field in item);
  const messageId = idField ? textOf(item, idField[0], MAX_ID) : "";
  const conversationId =
    textOf(item, "conversation_id", MAX_ID) || conversationOfLink(textOf(item, "chatlens_url", 4096)) || runConversation;
  return {
    source: idField ? idField[1] : "unknown",
    conversationId: conversationId || null,
    messageId: messageId || null,
    ts: timeOf(textOf(item, "time", MAX_LABEL)),
    senderName: textOf(item, "sender_name", 256) || null,
    category: labelOf(item, "category") || "other",
    severity: labelOf(item, "severity"),
    confidence: labelOf(item, "confidence"),
    quote: textOf(item, "quote", MAX_TEXT),
    quoteMatch: labelOf(item, "quote_match"),
    reason: textOf(item, "reason", MAX_TEXT),
    caveat: textOf(item, "caveat", MAX_TEXT),
  };
}

/** A file of a run, if it is a plain file really inside the findings folder and not too long. */
function readRunFile(realRoot: string, dir: string, name: string): Buffer | null {
  const file = join(dir, name);
  try {
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.size > MAX_FILE_BYTES) return null;
    const real = realpathSync(file);
    if (!real.startsWith(realRoot + sep)) return null;
    return readFileSync(real);
  } catch {
    return null;
  }
}

/** The conversation a run's summary (its summary.json, as read) says it was about, or "". */
function conversationOfSummary(bytes: Buffer | null): string {
  if (!bytes) return "";
  try {
    const summary: unknown = JSON.parse(bytes.toString("utf8"));
    return isRecord(summary) ? textOf(summary, "conversation_id", MAX_ID) : "";
  } catch {
    return "";
  }
}

export interface FindingsScan {
  /** False when there is no findings folder to read (or it is empty): nothing was looked at or changed. */
  available: boolean;
  /** Runs read for the first time, or again because their file changed. */
  imported: string[];
  /** Runs kept as they were. */
  unchanged: number;
  /** Runs removed because their file is gone from the folder. */
  removed: string[];
  /** Runs that couldn't be read, and why. What was kept of them before is left alone. */
  problems: { run: string; problem: string }[];
}

/**
 * Brings the library in step with the findings folder: reads the runs that are new or
 * changed (their findings.json or their summary.json), and removes those whose file is
 * gone. Nothing is ever written to the folder. It takes its turn among the changes to the
 * library. With no folder (none given, it isn't there right now, or it is empty, which is
 * how a drive that isn't mounted looks) nothing is changed, and neither is what was kept
 * from a folder inside it that couldn't be read.
 */
export function scanFindings(library: Library, root: string | undefined): Promise<FindingsScan> {
  return library.exclusive(() => {
    const scan: FindingsScan = { available: false, imported: [], unchanged: 0, removed: [], problems: [] };
    if (!root) return scan;
    let realRoot: string;
    try {
      realRoot = realpathSync(resolve(root));
      if (!lstatSync(realRoot).isDirectory()) return scan;
      // Listed here, so a folder that can't be read counts as not there. So does an empty
      // one: a mount point with no drive in it (or one Docker made in its place) is empty,
      // and must not look like "every run was deleted".
      if (readdirSync(realRoot).length === 0) return scan;
    } catch {
      return scan;
    }
    scan.available = true;

    const { db } = library;
    const { runs, unreadable } = findRuns(realRoot);
    const kept = new Map(
      (
        db
          .query("SELECT id, path, name, size_bytes, modified_at, summary_stamp, file_hash FROM finding_runs")
          .all() as {
          id: number;
          path: string;
          name: string;
          size_bytes: number;
          modified_at: string;
          summary_stamp: string;
          file_hash: string;
        }[]
      ).map((row) => [row.path, row]),
    );

    for (const run of runs) {
      const before = kept.get(run.path);
      kept.delete(run.path);
      if (
        before &&
        before.size_bytes === run.sizeBytes &&
        before.modified_at === run.modifiedAt &&
        before.summary_stamp === run.summaryStamp
      ) {
        scan.unchanged++;
        continue;
      }
      if (run.sizeBytes > MAX_FILE_BYTES) {
        scan.problems.push({ run: run.name, problem: "The findings file is too long to read." });
        continue;
      }
      const bytes = readRunFile(realRoot, run.dir, FINDINGS_FILE);
      if (!bytes) {
        scan.problems.push({ run: run.name, problem: "The findings file couldn't be read." });
        continue;
      }
      // The summary says which conversation the run was about, so it is part of the run
      const summary = readRunFile(realRoot, run.dir, SUMMARY_FILE);
      const hasher = createHash("sha256").update(bytes);
      if (summary) hasher.update(`\0${SUMMARY_FILE}\0`).update(summary);
      const hash = hasher.digest("hex");
      if (before && before.file_hash === hash) {
        // Touched, not changed
        db.query("UPDATE finding_runs SET size_bytes = ?, modified_at = ?, summary_stamp = ? WHERE id = ?").run(
          run.sizeBytes,
          run.modifiedAt,
          run.summaryStamp,
          before.id,
        );
        scan.unchanged++;
        continue;
      }
      let items: unknown;
      try {
        items = JSON.parse(bytes.toString("utf8"));
      } catch {
        scan.problems.push({ run: run.name, problem: "The findings file isn't JSON." });
        continue;
      }
      if (!Array.isArray(items) || items.some((item) => !isRecord(item))) {
        scan.problems.push({ run: run.name, problem: "The findings file isn't a list of findings." });
        continue;
      }
      if (items.length > MAX_RUN_FINDINGS) {
        scan.problems.push({ run: run.name, problem: `Only the first ${MAX_RUN_FINDINGS} findings were read.` });
      }
      const runConversation = conversationOfSummary(summary);
      const findings = (items as Record<string, unknown>[])
        .slice(0, MAX_RUN_FINDINGS)
        .map((item) => parseFinding(item, runConversation));

      db.transaction(() => {
        const now = new Date().toISOString();
        let runId: number;
        if (before) {
          runId = before.id;
          db.query("DELETE FROM findings WHERE run_id = ?").run(runId);
          db.query(
            `UPDATE finding_runs SET name = ?, size_bytes = ?, modified_at = ?, summary_stamp = ?, file_hash = ?,
                                     imported_at = ? WHERE id = ?`,
          ).run(run.name, run.sizeBytes, run.modifiedAt, run.summaryStamp, hash, now, runId);
        } else {
          runId = Number(
            db
              .query(
                `INSERT INTO finding_runs (path, name, size_bytes, modified_at, summary_stamp, file_hash, imported_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?)`,
              )
              .run(run.path, run.name, run.sizeBytes, run.modifiedAt, run.summaryStamp, hash, now).lastInsertRowid,
          );
        }
        const add = db.query(
          `INSERT INTO findings (run_id, position, source, conversation_id, message_id, ts, sender_name,
                                 category, severity, confidence, quote, quote_match, reason, caveat)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        findings.forEach((finding, position) =>
          add.run(
            runId,
            position,
            finding.source,
            finding.conversationId,
            finding.messageId,
            finding.ts,
            finding.senderName,
            finding.category,
            finding.severity,
            finding.confidence,
            finding.quote,
            finding.quoteMatch,
            finding.reason,
            finding.caveat,
          ),
        );
      })();
      scan.imported.push(run.name);
    }

    for (const folder of unreadable) {
      scan.problems.push({
        run: folder === "" ? basename(realRoot) : folder,
        problem: "This folder couldn't be read: the runs kept from it are left as they were.",
      });
    }

    // What is left was read from a file that is no longer there, unless it was in a folder
    // that couldn't be looked into
    for (const gone of kept.values()) {
      if (isWithin(gone.path, unreadable)) continue;
      db.query("DELETE FROM finding_runs WHERE id = ?").run(gone.id);
      scan.removed.push(gone.name);
    }
    return scan;
  });
}

/** Where a finding's message is in the library. */
interface Match {
  archiveId: number;
  conversationId: string;
  /** The message a link opens: a record shown as part of another stands for that one. */
  messageId: string;
  ts: number | null;
  personKey: string;
  senderName: string | null;
  isOwner: boolean;
}

interface MatchRow {
  archive_id: number;
  conversation_id: string;
  message_id: string;
  ts: number | null;
  person_key: string;
  sender_name: string | null;
  is_owner: number;
}

/**
 * The messages already looked up, per connection, for as long as nothing in the database
 * has changed. Every request lists all the findings that match its labels, so without
 * this each one would look up every finding's message again. `stamp` changes with any
 * write: this connection's own (total_changes) or another's (data_version), such as the
 * server's while the MCP endpoint reads through a connection of its own.
 */
const looked = new WeakMap<Database, { stamp: string; found: Map<string, Match | null> }>();

function lookedUp(db: Database): Map<string, Match | null> {
  const [[version]] = db.query("PRAGMA data_version").values() as [[number]];
  const [[changes]] = db.query("SELECT total_changes()").values() as [[number]];
  const stamp = `${version}:${changes}`;
  const cached = looked.get(db);
  if (cached && cached.stamp === stamp) return cached.found;
  const found = new Map<string, Match | null>();
  looked.set(db, { stamp, found });
  return found;
}

/**
 * Finds a finding's message among the archives of its source: the most recently changed
 * archive that has it, or only `archiveId` when given. Each message is looked up once
 * until the library changes.
 */
function matcher(db: Database, archiveId: number | undefined) {
  const only = archiveId ?? null;
  const COLUMNS = "mi.archive_id, mi.conversation_id, mi.message_id, mi.ts, mi.person_key, mi.sender_name, mi.is_owner";
  const NEWEST = "ORDER BY a.updated_at DESC, a.id DESC, mi.id LIMIT 1";
  const ARCHIVES = "a.state = 'ready' AND a.source = ?1 AND (?4 IS NULL OR a.id = ?4)";
  const own = db.query(
    `SELECT ${COLUMNS} FROM message_index mi JOIN archives a ON a.id = mi.archive_id
     WHERE mi.message_id = ?3 AND mi.conversation_id = ?2 AND ${ARCHIVES} ${NEWEST}`,
  );
  // A record the viewer shows as part of another message (a Viber edit record): which
  // message, and in which archive. Archive by archive, as the records are kept.
  const shownIn = db.query(
    `SELECT r.archive_id, r.message_id FROM archives a
     CROSS JOIN message_index_records r ON r.archive_id = a.id AND r.conversation_id = ?2 AND r.record_id = ?3
     WHERE ${ARCHIVES} ORDER BY a.updated_at DESC, a.id DESC LIMIT 1`,
  );
  // A Skype message's ID is its own in the whole account, so it says which conversation
  // it is in when the finding doesn't. Only when it names one conversation.
  const conversationsOf = db.query(
    `SELECT DISTINCT mi.conversation_id FROM message_index mi JOIN archives a ON a.id = mi.archive_id
     WHERE mi.message_id = ?2 AND a.state = 'ready' AND a.source = ?1 AND (?3 IS NULL OR a.id = ?3) LIMIT 2`,
  );

  const found = lookedUp(db);
  return (source: string, conversationId: string | null, messageId: string | null): Match | null => {
    if (messageId === null) return null;
    const key = JSON.stringify([only, source, conversationId, messageId]);
    const known = found.get(key);
    if (known !== undefined) return known;

    let conversation = conversationId;
    if (conversation === null && source === "skype") {
      const holding = conversationsOf.values(source, messageId, only) as [string][];
      if (holding.length === 1) conversation = holding[0][0];
    }
    let row: MatchRow | null = null;
    if (conversation !== null) {
      row = own.get(source, conversation, messageId, only) as MatchRow | null;
      if (!row) {
        const record = shownIn.get(source, conversation, messageId, only) as {
          archive_id: number;
          message_id: string;
        } | null;
        if (record) row = own.get(source, conversation, record.message_id, record.archive_id) as MatchRow | null;
      }
    }
    const match: Match | null = row && {
      archiveId: row.archive_id,
      conversationId: row.conversation_id,
      messageId: row.message_id,
      ts: row.ts,
      personKey: row.person_key,
      senderName: row.sender_name,
      isOwner: row.is_owner === 1,
    };
    found.set(key, match);
    return match;
  };
}

export interface FindingsParams {
  /** Only findings about messages this person sent (a key from listPeople). */
  person?: string;
  /** true: only about the owner's own messages; false: only about other people's. */
  mine?: boolean;
  /** Only findings whose message is in this archive. */
  archiveId?: number;
  conversationId?: string;
  /** Only this run (its name, from listFindingRuns). */
  run?: string;
  /** Only these categories. */
  categories?: string[];
  /** Only these severities. */
  severities?: string[];
  /** Only findings the analysis was at least this sure of: "high", "medium" or "low". */
  minConfidence?: string;
  /** Words to find in the quote or the reason, every one; case and accents don't matter. */
  query?: string;
  /** At or after, and before: milliseconds since 1970. */
  after?: number;
  before?: number;
  /** "severity" (the gravest first, the reading order), "newest" or "oldest". */
  order?: FindingsOrder;
  limit?: number;
  offset?: number;
}

export type FindingsOrder = "severity" | "newest" | "oldest";
export const FINDINGS_ORDERS: FindingsOrder[] = ["severity", "newest", "oldest"];

export interface Finding {
  findingId: string;
  /** The analysis run it comes from. */
  run: string;
  source: string;
  category: string;
  severity: string;
  confidence: string;
  /** The words of the message the finding is about, as the message has them. */
  quote: string;
  /** The analysis' reason, and what it says may speak against it. Its opinion, not fact. */
  reason: string;
  caveat: string;
  timestamp: string | null;
  senderName: string | null;
  /** Whether the library has the message. The fields below are null when it doesn't. */
  inLibrary: boolean;
  archiveId: string | null;
  personKey: string | null;
  isOwner: boolean | null;
  conversationId: string | null;
  conversationTitle: string | null;
  messageId: string | null;
  /** The hash that opens the message in ChatLens. */
  link: string | null;
}

export interface FindingsResult {
  /** How many findings match in all, and how they divide. */
  total: number;
  bySeverity: Record<string, number>;
  byCategory: Record<string, number>;
  findings: Finding[];
  /** How many analysis runs the library holds: 0 means there are no findings to ask about. */
  runs: number;
  /** True while some archive is still being indexed: its messages may not be found yet. */
  indexing: boolean;
}

export const DEFAULT_FINDINGS_LIMIT = 30;
export const MAX_FINDINGS_LIMIT = 200;

/** Where a value comes in an order; one the order doesn't know comes last. */
const rank = (value: string, order: string[]) => (order.includes(value) ? order.indexOf(value) : order.length);

interface FindingRow {
  id: number;
  run: string;
  run_id: number;
  position: number;
  source: string;
  conversation_id: string | null;
  message_id: string | null;
  ts: number | null;
  sender_name: string | null;
  category: string;
  severity: string;
  confidence: string;
  quote: string;
  reason: string;
  caveat: string;
}

/**
 * The findings, the gravest first unless another order is asked for. A limit that is
 * about the message (who sent it, which archive) leaves out the findings whose message
 * the library doesn't have, since nothing is known of them there.
 */
export function listFindings(library: Library, params: FindingsParams = {}): FindingsResult {
  const { db } = library;
  const where: string[] = [];
  const values: (string | number)[] = [];
  const oneOf = (column: string, wanted: string[] | undefined) => {
    if (!wanted || wanted.length === 0) return;
    where.push(`${column} IN (${wanted.map(() => "?").join(", ")})`);
    values.push(...wanted.map((value) => value.trim().toLowerCase()));
  };
  oneOf("f.category", params.categories);
  oneOf("f.severity", params.severities);
  if (params.minConfidence !== undefined) {
    oneOf("f.confidence", CONFIDENCES.slice(0, rank(params.minConfidence.trim().toLowerCase(), CONFIDENCES) + 1));
  }
  if (params.run !== undefined) {
    where.push("r.name = ?");
    values.push(params.run);
  }
  const rows = db
    .query(
      `SELECT f.id, r.name AS run, f.run_id, f.position, f.source, f.conversation_id, f.message_id, f.ts,
              f.sender_name, f.category, f.severity, f.confidence, f.quote, f.reason, f.caveat
       FROM findings f JOIN finding_runs r ON r.id = f.run_id
       ${where.length > 0 ? `WHERE ${where.join(" AND ")}` : ""}
       ORDER BY r.name, f.position`,
    )
    .all(...values) as FindingRow[];

  const match = matcher(db, params.archiveId);
  const aboutMessage = params.person !== undefined || params.mine !== undefined || params.archiveId !== undefined;
  const words = comparable((params.query ?? "").trim()).split(" ").filter(Boolean);

  const chosen: { row: FindingRow; found: Match | null; ts: number | null }[] = [];
  for (const row of rows) {
    const found = match(row.source, row.conversation_id, row.message_id);
    if (!found && aboutMessage) continue;
    if (found) {
      if (params.person !== undefined && found.personKey !== params.person) continue;
      if (params.mine !== undefined && found.isOwner !== params.mine) continue;
    }
    const conversationId = found?.conversationId ?? row.conversation_id;
    if (params.conversationId !== undefined && conversationId !== params.conversationId) continue;
    // The library's own time for the message, where it has the message
    const ts = found ? found.ts : row.ts;
    if (params.after !== undefined && (ts === null || ts < params.after)) continue;
    if (params.before !== undefined && (ts === null || ts >= params.before)) continue;
    if (words.length > 0) {
      const text = comparable(`${row.quote}\n${row.reason}`);
      if (!words.every((word) => text.includes(word))) continue;
    }
    chosen.push({ row, found, ts });
  }

  // A finding with no time comes after those that have one, whichever way time runs
  const byTime = (direction: 1 | -1) => (a: (typeof chosen)[number], b: (typeof chosen)[number]) =>
    a.ts === null || b.ts === null ? Number(a.ts === null) - Number(b.ts === null) : direction * (a.ts - b.ts);
  const order = params.order ?? "severity";
  const oldest = byTime(1);
  chosen.sort(
    order === "newest"
      ? byTime(-1)
      : order === "oldest"
        ? oldest
        : (a, b) =>
            rank(a.row.severity, SEVERITIES) - rank(b.row.severity, SEVERITIES) ||
            rank(a.row.category, CATEGORIES) - rank(b.row.category, CATEGORIES) ||
            rank(a.row.confidence, CONFIDENCES) - rank(b.row.confidence, CONFIDENCES) ||
            oldest(a, b),
  );

  const count = (labelOfRow: (row: FindingRow) => string) => {
    const counts: Record<string, number> = {};
    for (const { row } of chosen) counts[labelOfRow(row)] = (counts[labelOfRow(row)] ?? 0) + 1;
    return counts;
  };
  const limit = Math.min(Math.max(1, Math.trunc(params.limit ?? DEFAULT_FINDINGS_LIMIT)), MAX_FINDINGS_LIMIT);
  const offset = Math.max(0, Math.trunc(params.offset ?? 0));
  const titleOf = db.query("SELECT title FROM conversations WHERE archive_id = ? AND id = ?");

  return {
    total: chosen.length,
    bySeverity: count((row) => row.severity),
    byCategory: count((row) => row.category),
    findings: chosen.slice(offset, offset + limit).map(({ row, found, ts }): Finding => {
      const title = found
        ? ((titleOf.get(found.archiveId, found.conversationId) as { title: string } | null)?.title ?? null)
        : null;
      return {
        findingId: String(row.id),
        run: row.run,
        source: row.source,
        category: row.category,
        severity: row.severity,
        confidence: row.confidence,
        quote: row.quote,
        reason: row.reason,
        caveat: row.caveat,
        timestamp: ts === null ? null : new Date(ts).toISOString(),
        senderName: found?.senderName ?? row.sender_name,
        inLibrary: found !== null,
        archiveId: found ? String(found.archiveId) : null,
        personKey: found?.personKey ?? null,
        isOwner: found ? found.isOwner : null,
        conversationId: found?.conversationId ?? row.conversation_id,
        conversationTitle: title,
        messageId: found?.messageId ?? row.message_id,
        link: found ? linkTo(found.conversationId, found.messageId) : null,
      };
    }),
    runs: (db.query("SELECT count(*) AS n FROM finding_runs").get() as { n: number }).n,
    indexing: behind(db).length > 0,
  };
}

export interface FindingRun {
  /** Its name: its folder within the findings folder. What `run` takes. */
  run: string;
  /** The sources its findings are about. */
  sources: string[];
  findings: number;
  bySeverity: Record<string, number>;
  /** The conversations its findings are about, where they say. */
  conversationIds: string[];
  /** When its file was last changed, and when ChatLens read it. */
  modifiedAt: string;
  importedAt: string;
}

/** The analysis runs the library holds, by name. */
export function listFindingRuns(library: Library): FindingRun[] {
  const { db } = library;
  const runs = db
    .query("SELECT id, name, modified_at, imported_at FROM finding_runs ORDER BY name")
    .all() as { id: number; name: string; modified_at: string; imported_at: string }[];
  const parts = db.query(
    "SELECT source, severity, conversation_id, count(*) AS n FROM findings WHERE run_id = ? GROUP BY 1, 2, 3",
  );
  return runs.map((run) => {
    const rows = parts.all(run.id) as { source: string; severity: string; conversation_id: string | null; n: number }[];
    const bySeverity: Record<string, number> = {};
    for (const row of rows) bySeverity[row.severity] = (bySeverity[row.severity] ?? 0) + row.n;
    return {
      run: run.name,
      sources: [...new Set(rows.map((row) => row.source))].sort(),
      findings: rows.reduce((sum, row) => sum + row.n, 0),
      bySeverity,
      conversationIds: [...new Set(rows.flatMap((row) => (row.conversation_id === null ? [] : [row.conversation_id])))].sort(),
      modifiedAt: run.modified_at,
      importedAt: run.imported_at,
    };
  });
}

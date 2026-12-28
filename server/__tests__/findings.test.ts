import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { Database } from "bun:sqlite";
import { chmodSync, mkdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CONVERSATION_ID, messageIdFor } from "../../src/__tests__/fixtures/syntheticExport";
import viberSample from "../../src/__tests__/fixtures/viberSample.json";
import { viberSource } from "../../src/sources/viber";
import {
  findingsOfConversation,
  listFindingRuns,
  listFindings,
  scanFindings,
  type FindingRun,
  type FindingsResult,
  type FindingsScan,
} from "../findings";
import { createHandler, MCP_PATH, WRITE_HEADER } from "../http";
import { openLibrary, removeArchive, type Library } from "../library";
import { openMcp } from "../mcp";
import { skypeExport, store, tempDir, viberExport } from "../testing/synthetic";

// Findings over a temporary library. Everything here is made up: the viewer's synthetic
// Skype export, the Viber exporter's own sample, and findings written for these tests in
// the shape chatlens-analysis writes them.

let dataDir: string;
let findingsDir: string;
let library: Library;

beforeEach(() => {
  dataDir = tempDir("findings-data");
  findingsDir = tempDir("findings-folder");
  library = openLibrary(dataDir);
});
afterEach(() => {
  library.close();
  rmSync(dataDir, { recursive: true, force: true });
  rmSync(findingsDir, { recursive: true, force: true });
});

const ALICE = "viber:tel:+10000000002";
const VIBER_DIRECT = "viber:10";
const BASE = "http://10.0.0.10:4180/";

interface Label {
  category?: string;
  severity?: string;
  confidence?: string;
  quote?: string;
  reason?: string;
}

/** A finding as viber_analyze.py writes it. */
const viberFinding = (id: number, timestamp: number, label: Label = {}) => ({
  message_key: `m${id}`,
  quote: label.quote ?? "Hello there",
  category: label.category ?? "sarcasm",
  severity: label.severity ?? "low",
  confidence: label.confidence ?? "medium",
  reason: label.reason ?? "A made-up reason.",
  caveat: "A made-up caveat.",
  quote_match: "exact",
  time: new Date(timestamp).toISOString(),
  sender_name: "Alice Example",
  sender_id: "viber:2",
  viber_id: String(id),
  conversation_id: VIBER_DIRECT,
  source_index: id,
  context: [{ key: `m${id}`, time: "", sender: "Alice Example", text: "context is not kept" }],
  source_url: `history.html#m${id}`,
  chatlens_url: `${BASE}#conversationId=viber%3A10&messageId=${id}`,
});

/** A Viber finding that doesn't say which conversation it is in. */
function bareViberFinding(id: number, timestamp: number) {
  const finding: Partial<ReturnType<typeof viberFinding>> = viberFinding(id, timestamp);
  delete finding.conversation_id;
  delete finding.chatlens_url;
  return finding;
}

/** A finding as skype_analyze.py writes it: its conversation is only in its link. */
const skypeFinding = (n: number, linked = true, label: Label = {}) => ({
  message_key: `m${n}`,
  quote: label.quote ?? "synthetic",
  category: label.category ?? "direct_insult",
  severity: label.severity ?? "medium",
  confidence: label.confidence ?? "high",
  reason: label.reason ?? "Another made-up reason.",
  caveat: "",
  quote_match: "exact",
  time: new Date(1600000000000 + n * 1000).toISOString(),
  sender_name: "Synthetic Other",
  sender_id: "8:live:.cid.synthetic-other",
  skype_id: messageIdFor(n),
  source_index: n,
  context: [],
  source_url: `history.html#m${n}`,
  chatlens_url: linked
    ? `${BASE}#conversationId=${encodeURIComponent(CONVERSATION_ID)}&messageId=${messageIdFor(n)}`
    : "",
});

/** Writes a run's findings.json; returns its folder. */
function writeRun(name: string, findings: unknown, extra: Record<string, unknown> = {}): string {
  const dir = join(findingsDir, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "findings.json"), typeof findings === "string" ? findings : JSON.stringify(findings));
  for (const [file, contents] of Object.entries(extra)) writeFileSync(join(dir, file), JSON.stringify(contents));
  return dir;
}

const scan = () => scanFindings(library, findingsDir);
const ids = (result: FindingsResult) => result.findings.map((finding) => finding.messageId);
const count = (table: string) => (library.db.query(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;

/** The Viber sample with a message of Alice's that she edited twice (records 901 and 902). */
function viberWithEdits() {
  const raw = structuredClone(viberSample) as typeof viberSample & { chats: { messages: unknown[] }[] };
  const text = "A synthetic message that is long enough to be told apart, about nothing at all.";
  const earlier = "A synthetic message that is long enough to be told apart, about nothing much at all.";
  const at = 1800000000000;
  raw.chats[0].messages.push(
    { id: 900, timestamp: at, authorId: 2, outgoing: false, kind: "text", text },
    { id: 901, timestamp: at + 30000, authorId: 2, outgoing: false, kind: "text", text: earlier, edited: true },
    { id: 902, timestamp: at + 48000, authorId: 2, outgoing: false, kind: "text", text, edited: true },
  );
  return viberSource.fromJson(raw);
}

describe("reading the findings folder", () => {
  it("reads each run's findings.json, and only what a finding is", async () => {
    writeRun("viber-analysis-1", [viberFinding(101, 1700000000000), viberFinding(103, 1700000120000)]);
    writeRun("nested/skype-analysis-1", [skypeFinding(3)]);
    // Not runs: no findings.json, a hidden folder, and one too deep to be looked for
    mkdirSync(join(findingsDir, "notes"));
    writeRun(".hidden", [viberFinding(101, 0)]);
    writeRun("a/b/c", [viberFinding(101, 0)]);

    expect(await scan()).toEqual({
      available: true,
      imported: ["nested/skype-analysis-1", "viber-analysis-1"],
      unchanged: 0,
      removed: [],
      problems: [],
    });
    expect(listFindingRuns(library)).toMatchObject([
      { run: "nested/skype-analysis-1", sources: ["skype"], findings: 1, conversationIds: [CONVERSATION_ID] },
      {
        run: "viber-analysis-1",
        sources: ["viber"],
        findings: 2,
        bySeverity: { low: 2 },
        conversationIds: [VIBER_DIRECT],
      },
    ]);
    // The messages around a finding are the library's to give, not kept twice
    const columns = (library.db.query("PRAGMA table_info(findings)").all() as { name: string }[]).map((c) => c.name);
    expect(columns).not.toContain("context");
    expect(JSON.stringify(library.db.query("SELECT * FROM findings").all())).not.toContain("context is not kept");
  });

  it("reads a run again only when its file changed, and removes one whose file is gone", async () => {
    const dir = writeRun("viber-analysis-1", [viberFinding(101, 1700000000000)]);
    writeRun("viber-analysis-2", [viberFinding(103, 1700000120000)]);
    await scan();
    const [first] = listFindingRuns(library);

    expect(await scan()).toMatchObject({ imported: [], unchanged: 2, removed: [] });

    // Touched but the same: not read again
    utimesSync(join(dir, "findings.json"), new Date(), new Date(Date.now() + 5000));
    expect(await scan()).toMatchObject({ imported: [], unchanged: 2 });
    expect(listFindingRuns(library)[0].importedAt).toBe(first.importedAt);

    // A new analysis in the same folder takes the old one's place
    writeRun("viber-analysis-1", [viberFinding(102, 1700000060000), viberFinding(103, 1700000120000)]);
    rmSync(join(findingsDir, "viber-analysis-2"), { recursive: true });
    expect(await scan()).toMatchObject({ imported: ["viber-analysis-1"], unchanged: 0, removed: ["viber-analysis-2"] });
    expect(listFindingRuns(library)).toMatchObject([{ run: "viber-analysis-1", findings: 2 }]);
    expect(ids(listFindings(library, { order: "oldest" }))).toEqual(["102", "103"]);
    expect(count("findings")).toBe(2);
  });

  it("changes nothing when the folder isn't there, or isn't given", async () => {
    writeRun("viber-analysis-1", [viberFinding(101, 1700000000000)]);
    await scan();

    // A drive that isn't mounted must not look like "every run was deleted"
    rmSync(findingsDir, { recursive: true });
    const empty: FindingsScan = { available: false, imported: [], unchanged: 0, removed: [], problems: [] };
    expect(await scan()).toEqual(empty);
    expect(await scanFindings(library, undefined)).toEqual(empty);
    expect(listFindingRuns(library)).toHaveLength(1);

    // Nor an empty folder where the drive should be, as Docker makes when it isn't mounted
    mkdirSync(findingsDir);
    expect(await scan()).toEqual(empty);
    expect(listFindingRuns(library)).toHaveLength(1);
  });

  it("keeps the runs in a folder it can't look into", async () => {
    writeRun("viber/analysis-1", [viberFinding(101, 1700000000000)]);
    writeRun("viber-analysis-2", [viberFinding(103, 1700000120000)]);
    await scan();
    expect(listFindingRuns(library)).toHaveLength(2);

    const locked = join(findingsDir, "viber");
    chmodSync(locked, 0o000);
    try {
      const result = await scan();
      expect(result.removed).toEqual([]);
      // Whoever may read anything (root) reads it after all, and then nothing is wrong
      if (process.getuid?.() !== 0) {
        expect(result.problems).toEqual([{ run: "viber", problem: expect.stringContaining("couldn't be read") }]);
      }
      expect(listFindingRuns(library).map((run) => run.run)).toEqual(["viber-analysis-2", "viber/analysis-1"]);
    } finally {
      chmodSync(locked, 0o755);
    }

    // A folder that is really gone takes its runs with it
    rmSync(locked, { recursive: true });
    expect(await scan()).toMatchObject({ removed: ["viber/analysis-1"], problems: [] });
  });

  it("keeps what it had of a run whose file can't be read as findings", async () => {
    writeRun("viber-analysis-1", [viberFinding(101, 1700000000000)]);
    await scan();

    writeRun("viber-analysis-1", "{ not json");
    writeRun("not-a-list", { findings: [] });
    writeRun("not-findings", [1, 2, 3]);
    const result = await scan();
    expect(result.imported).toEqual([]);
    expect(result.problems.map((problem) => problem.run).sort()).toEqual([
      "not-a-list",
      "not-findings",
      "viber-analysis-1",
    ]);
    expect(listFindingRuns(library)).toMatchObject([{ run: "viber-analysis-1", findings: 1 }]);
  });

  it("doesn't follow a link out of the folder", async () => {
    const outside = tempDir("findings-outside");
    try {
      writeFileSync(join(outside, "findings.json"), JSON.stringify([viberFinding(101, 1700000000000)]));
      mkdirSync(join(findingsDir, "linked-file"));
      symlinkSync(join(outside, "findings.json"), join(findingsDir, "linked-file", "findings.json"));
      symlinkSync(outside, join(findingsDir, "linked-folder"));

      expect(await scan()).toMatchObject({ available: true, imported: [], problems: [] });
      expect(count("findings")).toBe(0);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("takes a finding with odd or missing fields as it is", async () => {
    writeRun("odd", [
      {},
      { viber_id: 101, conversation_id: VIBER_DIRECT, severity: " HIGH ", category: "Threat", quote: 7, time: "soon" },
      { skype_id: "1", chatlens_url: "not a link", quote: "x".repeat(10_000) },
    ]);
    expect(await scan()).toMatchObject({ imported: ["odd"], problems: [] });
    const { findings } = listFindings(library, { order: "oldest", run: "odd" });
    expect(findings).toHaveLength(3);
    expect(findings.find((finding) => finding.source === "viber")).toMatchObject({
      severity: "high",
      category: "threat",
      quote: "7",
      timestamp: null,
      messageId: "101",
    });
    expect(findings.find((finding) => finding.source === "unknown")).toMatchObject({
      category: "other",
      messageId: null,
      inLibrary: false,
    });
    expect(findings.find((finding) => finding.source === "skype")!.quote).toHaveLength(4000);
  });
});

describe("findings and the library's messages", () => {
  it("joins a finding to its message: who sent it, where it is, and its link", async () => {
    const viber = await store(library, viberExport(), "Viber");
    writeRun("viber-analysis-1", [viberFinding(101, 1700000000000), viberFinding(102, 1700000060000)]);
    await scan();

    const result = listFindings(library, { order: "oldest" });
    expect(result).toMatchObject({ total: 2, runs: 1, indexing: false, bySeverity: { low: 2 }, byCategory: { sarcasm: 2 } });
    expect(result.findings[0]).toMatchObject({
      run: "viber-analysis-1",
      source: "viber",
      category: "sarcasm",
      severity: "low",
      confidence: "medium",
      quote: "Hello there",
      reason: "A made-up reason.",
      caveat: "A made-up caveat.",
      timestamp: "2023-11-14T22:13:20.000Z",
      inLibrary: true,
      archiveId: viber.id,
      personKey: ALICE,
      isOwner: false,
      conversationId: VIBER_DIRECT,
      messageId: "101",
      link: "#conversationId=viber%3A10&messageId=101",
    });
    expect(result.findings[0].conversationTitle).toBeTruthy();
    expect(result.findings[1]).toMatchObject({ messageId: "102", isOwner: true });
  });

  it("limits findings to one person's messages, or the owner's", async () => {
    await store(library, viberExport(), "Viber");
    writeRun("viber-analysis-1", [
      viberFinding(101, 1700000000000),
      viberFinding(102, 1700000060000),
      viberFinding(103, 1700000120000),
      // A message the library doesn't have
      viberFinding(5555, 1700000900000),
    ]);
    await scan();

    expect(listFindings(library).total).toBe(4);
    expect(ids(listFindings(library, { person: ALICE, order: "oldest" }))).toEqual(["101", "103"]);
    expect(ids(listFindings(library, { mine: true }))).toEqual(["102"]);
    expect(ids(listFindings(library, { mine: false, order: "newest" }))).toEqual(["103", "101"]);
    expect(listFindings(library, { person: "viber:tel:+19999999999" }).total).toBe(0);
  });

  it("says when the library doesn't have a finding's message, and finds it once it does", async () => {
    writeRun("viber-analysis-1", [viberFinding(101, 1700000000000)]);
    await scan();

    const [before] = listFindings(library).findings;
    expect(before).toMatchObject({
      inLibrary: false,
      archiveId: null,
      personKey: null,
      isOwner: null,
      link: null,
      // What the analysis itself said is still given
      conversationId: VIBER_DIRECT,
      messageId: "101",
      senderName: "Alice Example",
      timestamp: "2023-11-14T22:13:20.000Z",
    });

    // The archive comes later: nothing has to be read again
    const viber = await store(library, viberExport(), "Viber");
    expect(listFindings(library).findings[0]).toMatchObject({ inLibrary: true, archiveId: viber.id, personKey: ALICE });

    // And goes: the finding stays
    await library.exclusive(() => removeArchive(library, Number(viber.id)));
    expect(listFindings(library).findings[0]).toMatchObject({ inLibrary: false, messageId: "101" });
  });

  it("gives the message a link opens when the finding is about a record shown in another", async () => {
    await store(library, viberWithEdits(), "Viber");
    writeRun("viber-analysis-1", [viberFinding(901, 1800000030000)]);
    await scan();

    expect(listFindings(library).findings[0]).toMatchObject({
      inLibrary: true,
      messageId: "900",
      personKey: ALICE,
      link: "#conversationId=viber%3A10&messageId=900",
    });
  });

  it("finds a Skype finding's conversation from its link, or from the message's own ID", async () => {
    // One conversation only: the synthetic export numbers every conversation's messages alike
    const alone = skypeExport(30);
    alone.conversations = alone.conversations.filter((conversation) => conversation.id === CONVERSATION_ID);
    const skype = await store(library, alone, "Skype");
    // Viber numbers its messages from 1 in every account: an ID alone must never name one
    await store(library, viberExport(), "Viber");
    writeRun("skype-analysis-1", [skypeFinding(3), skypeFinding(4, false)]);
    const bare = bareViberFinding(101, 1700000000000);
    writeRun("viber-bare", [bare]);
    await scan();

    const skypeFound = listFindings(library, { run: "skype-analysis-1", order: "oldest" }).findings;
    expect(skypeFound).toHaveLength(2);
    for (const n of [3, 4]) {
      expect(skypeFound.find((finding) => finding.messageId === messageIdFor(n))).toMatchObject({
        inLibrary: true,
        archiveId: skype.id,
        conversationId: CONVERSATION_ID,
        messageId: messageIdFor(n),
      });
    }
    expect(listFindings(library, { run: "viber-bare" }).findings[0]).toMatchObject({
      inLibrary: false,
      conversationId: null,
    });

    // An ID two conversations have names neither
    const both = await store(library, skypeExport(30), "Skype, every conversation");
    const found = listFindings(library, { run: "skype-analysis-1" }).findings;
    expect(found.find((finding) => finding.messageId === messageIdFor(4))).toMatchObject({ inLibrary: false });
    expect(found.find((finding) => finding.messageId === messageIdFor(3))).toMatchObject({
      inLibrary: true,
      archiveId: both.id,
    });
  });

  it("takes a run's conversation from its summary when its findings don't say", async () => {
    await store(library, viberExport(), "Viber");
    const bare = bareViberFinding(101, 1700000000000);
    writeRun("viber-analysis-1", [bare], { "summary.json": { conversation_id: VIBER_DIRECT, complete: true } });
    await scan();

    expect(listFindings(library).findings[0]).toMatchObject({ inLibrary: true, conversationId: VIBER_DIRECT });
  });

  it("reads a run again when its summary comes after its findings", async () => {
    await store(library, viberExport(), "Viber");
    const dir = writeRun("viber-analysis-1", [bareViberFinding(101, 1700000000000)]);
    await scan();
    expect(listFindings(library).findings[0]).toMatchObject({ inLibrary: false, conversationId: null });

    writeFileSync(join(dir, "summary.json"), JSON.stringify({ conversation_id: VIBER_DIRECT, complete: true }));
    expect(await scan()).toMatchObject({ imported: ["viber-analysis-1"] });
    expect(listFindings(library).findings[0]).toMatchObject({ inLibrary: true, conversationId: VIBER_DIRECT });

    // Touched, not changed: not read again
    utimesSync(join(dir, "summary.json"), new Date(), new Date(Date.now() + 5000));
    expect(await scan()).toMatchObject({ imported: [], unchanged: 1 });
  });

  it("finds a message that comes after a first look, through another connection too", async () => {
    writeRun("viber-analysis-1", [viberFinding(101, 1700000000000)]);
    await scan();
    // As the MCP endpoint reads: a read-only connection of its own
    const db = new Database(library.db.filename, { readonly: true, strict: true });
    try {
      const reader = { ...library, db };
      expect(listFindings(reader).findings[0].inLibrary).toBe(false);
      expect(listFindings(library).findings[0].inLibrary).toBe(false);

      await store(library, viberExport(), "Viber");
      expect(listFindings(library).findings[0].inLibrary).toBe(true);
      expect(listFindings(reader).findings[0].inLibrary).toBe(true);
    } finally {
      db.close();
    }
  });

  it("reads the gravest first, and limits by label, words, time, run and archive", async () => {
    const viber = await store(library, viberExport(), "Viber");
    const skype = await store(library, skypeExport(30), "Skype");
    writeRun("viber-analysis-1", [
      viberFinding(101, 1700000000000, { severity: "low", category: "sarcasm", confidence: "low" }),
      viberFinding(103, 1700000120000, { severity: "high", category: "belittling", quote: "Meet at 5pm?" }),
      viberFinding(109, 1700000480000, { severity: "high", category: "threat", reason: "Λόγος με τόνους." }),
      viberFinding(112, 1700000660000, { severity: "medium", category: "direct_insult", confidence: "high" }),
    ]);
    writeRun("skype-analysis-1", [skypeFinding(3, true, { severity: "high", category: "threat" })]);
    await scan();

    // Severity, then the categories' reading order, then time
    const all = listFindings(library);
    expect(all.findings.map((f) => [f.severity, f.category, f.messageId])).toEqual([
      ["high", "threat", messageIdFor(3)],
      ["high", "threat", "109"],
      ["high", "belittling", "103"],
      ["medium", "direct_insult", "112"],
      ["low", "sarcasm", "101"],
    ]);
    expect(all).toMatchObject({
      total: 5,
      bySeverity: { high: 3, medium: 1, low: 1 },
      byCategory: { threat: 2, belittling: 1, direct_insult: 1, sarcasm: 1 },
    });

    expect(ids(listFindings(library, { severities: ["high"], categories: ["Threat"], archiveId: Number(viber.id) }))).toEqual([
      "109",
    ]);
    expect(ids(listFindings(library, { archiveId: Number(skype.id) }))).toEqual([messageIdFor(3)]);
    expect(ids(listFindings(library, { run: "viber-analysis-1", minConfidence: "high" }))).toEqual(["112"]);
    expect(listFindings(library, { minConfidence: "medium" }).total).toBe(4);
    expect(ids(listFindings(library, { conversationId: CONVERSATION_ID }))).toEqual([messageIdFor(3)]);
    // In the quote or the reason; case and accents don't matter
    expect(ids(listFindings(library, { query: "MEET 5pm" }))).toEqual(["103"]);
    expect(ids(listFindings(library, { query: "λογοσ τονους" }))).toEqual(["109"]);
    expect(ids(listFindings(library, { after: 1700000120000, before: 1700000660000, order: "oldest" }))).toEqual([
      "103",
      "109",
    ]);
    // A page of them, counted whole
    const page = listFindings(library, { limit: 2, offset: 1 });
    expect(page.total).toBe(5);
    expect(ids(page)).toEqual(["109", "103"]);
  });
});

describe("a conversation's findings, for marking its messages", () => {
  it("gives them by the message the viewer shows, the gravest first, and only that archive's", async () => {
    const viber = await store(library, viberWithEdits(), "Viber");
    const skype = await store(library, skypeExport(30), "Skype");
    writeRun("viber-analysis-1", [
      viberFinding(103, 1700000120000, { severity: "low" }),
      viberFinding(103, 1700000120000, { severity: "high", category: "threat", quote: "Meet at 5pm?" }),
      viberFinding(101, 1700000000000),
      // About an earlier wording: marked on the message as it is shown
      viberFinding(901, 1800000030000),
      // Not in the library
      viberFinding(5555, 1700000900000),
    ]);
    writeRun("skype-analysis-1", [skypeFinding(3)]);
    // More findings than a page of the list holds: every one is given
    writeRun(
      "viber-analysis-2",
      Array.from({ length: 250 }, (_, index) => viberFinding(102, 1700000060000, { quote: `Hi ${index}` })),
    );
    await scan();

    const marks = findingsOfConversation(library, Number(viber.id), VIBER_DIRECT);
    expect(Object.keys(marks).sort()).toEqual(["101", "102", "103", "900"]);
    expect(marks["103"].map((finding) => finding.severity)).toEqual(["high", "low"]);
    expect(marks["103"][0]).toMatchObject({ category: "threat", quote: "Meet at 5pm?", inLibrary: true });
    expect(marks["900"]).toHaveLength(1);
    expect(marks["102"]).toHaveLength(250);

    expect(Object.keys(findingsOfConversation(library, Number(skype.id), CONVERSATION_ID))).toEqual([messageIdFor(3)]);
    // Another archive's conversation, or one nobody analysed
    expect(findingsOfConversation(library, Number(skype.id), VIBER_DIRECT)).toEqual({});
    expect(findingsOfConversation(library, Number(viber.id), "viber:20")).toEqual({});
  });

  it("is served for an archive's conversation", async () => {
    const viber = await store(library, viberExport(), "Viber");
    writeRun("viber-analysis-1", [viberFinding(103, 1700000120000)]);
    await scan();
    const handler = createHandler({ library });
    const get = async (path: string) => (await handler(new Request(`http://localhost${path}`))) as Response;

    const response = await get(`/api/archives/${viber.id}/findings?id=${encodeURIComponent(VIBER_DIRECT)}`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(
      JSON.parse(JSON.stringify({ findings: findingsOfConversation(library, Number(viber.id), VIBER_DIRECT) })),
    );
    expect(await (await get(`/api/archives/${viber.id}/findings?id=viber%3A20`)).json()).toEqual({ findings: {} });
    expect((await get(`/api/archives/${viber.id}/findings`)).status).toBe(404);
    expect((await get("/api/archives/x/findings?id=viber%3A10")).status).toBe(404);
  });
});

describe("findings over HTTP", () => {
  const get = async (handler: ReturnType<typeof createHandler>, path: string) =>
    (await handler(new Request(`http://localhost${path}`))) as Response;

  it("lists findings and runs, and says what is wrong with a request", async () => {
    await store(library, viberExport(), "Viber");
    writeRun("viber-analysis-1", [
      viberFinding(101, 1700000000000),
      viberFinding(102, 1700000060000, { severity: "high", category: "threat" }),
    ]);
    await scan();
    const handler = createHandler({ library, findingsDir });

    const all = (await (await get(handler, "/api/findings")).json()) as FindingsResult;
    expect(all).toEqual(JSON.parse(JSON.stringify(listFindings(library))));
    const some = (await (
      await get(handler, `/api/findings?person=${encodeURIComponent(ALICE)}&severity=low,high&order=newest&limit=5`)
    ).json()) as FindingsResult;
    expect(ids(some)).toEqual(["101"]);
    const { runs } = (await (await get(handler, "/api/findings/runs")).json()) as { runs: FindingRun[] };
    expect(runs.map((run) => run.run)).toEqual(["viber-analysis-1"]);

    for (const bad of ["archive=x", "mine=yes", "confidence=sure", "order=random", "after=tomorrow", "limit=-1"]) {
      expect((await get(handler, `/api/findings?${bad}`)).status).toBe(400);
    }
    expect((await get(handler, "/api/findings/other")).status).toBe(404);
  });

  it("reads the folder again when ChatLens itself asks", async () => {
    const handler = createHandler({ library, findingsDir });
    writeRun("viber-analysis-1", [viberFinding(101, 1700000000000)]);
    const ask = (headers: Record<string, string>) =>
      handler(new Request("http://localhost/api/findings/scan", { method: "POST", headers })) as Promise<Response>;

    // Not from another website
    expect((await ask({})).status).toBe(403);
    expect((await ask({ [WRITE_HEADER]: "1", Origin: "http://elsewhere.example" })).status).toBe(403);
    expect(count("finding_runs")).toBe(0);

    const response = await ask({ [WRITE_HEADER]: "1" });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ available: true, imported: ["viber-analysis-1"] });
    expect(count("finding_runs")).toBe(1);

    // A server with no findings folder says so
    const without = createHandler({ library });
    const none = (await without(
      new Request("http://localhost/api/findings/scan", { method: "POST", headers: { [WRITE_HEADER]: "1" } }),
    )) as Response;
    expect(await none.json()).toMatchObject({ available: false });
    expect(count("finding_runs")).toBe(1);
  });
});

describe("findings for an assistant", () => {
  const TOKEN = "synthetic-token-0123456789abcdef0123456789";

  async function tool(name: string, args: Record<string, unknown> = {}) {
    const mcp = openMcp(library, TOKEN);
    try {
      const response = await mcp.handle(
        new Request(`http://localhost${MCP_PATH}`, {
          method: "POST",
          headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
        }),
      );
      const { result } = (await response.json()) as {
        result: { content: { text: string }[]; structuredContent?: unknown; isError?: boolean };
      };
      return result;
    } finally {
      mcp.close();
    }
  }

  it("answers 'what did this person say that was marked' in one call", async () => {
    await store(library, viberExport(), "Viber");
    writeRun("viber-analysis-1", [
      viberFinding(101, 1700000000000, { severity: "high", category: "direct_insult" }),
      viberFinding(102, 1700000060000),
      viberFinding(103, 1700000120000),
    ]);
    await scan();

    const result = await tool("list_findings", { person: ALICE, categories: ["direct_insult", "threat"] });
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toEqual(
      JSON.parse(JSON.stringify(listFindings(library, { person: ALICE, categories: ["direct_insult", "threat"] }))),
    );
    expect(ids(result.structuredContent as FindingsResult)).toEqual(["101"]);

    const runs = (await tool("list_finding_runs")).structuredContent as { runs: FindingRun[] };
    expect(runs.runs).toMatchObject([{ run: "viber-analysis-1", findings: 3, conversationIds: [VIBER_DIRECT] }]);
  });

  it("says there are no findings rather than nothing to find, and what is wrong with an argument", async () => {
    expect((await tool("list_findings", { person: ALICE })).structuredContent).toMatchObject({ total: 0, runs: 0 });

    for (const [args, said] of [
      [{ order: "random" }, "order must be one of"],
      [{ minConfidence: "sure" }, "minConfidence must be one of"],
      [{ categories: [1] }, "categories must be a list"],
      [{ severity: "high" }, "Unknown argument"],
    ] as const) {
      const result = await tool("list_findings", args);
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain(said);
    }
  });

  it("changes nothing, and can't", async () => {
    writeRun("viber-analysis-1", [viberFinding(101, 1700000000000)]);
    await scan();
    const mcp = openMcp(library, TOKEN);
    try {
      await tool("list_findings");
      await tool("list_finding_runs");
      expect([count("finding_runs"), count("findings")]).toEqual([1, 1]);
    } finally {
      mcp.close();
    }
  });
});

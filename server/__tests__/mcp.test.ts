import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { rmSync } from "node:fs";
import {
  CONVERSATION_ID,
  OTHER_ID,
  OWNER_ID,
  createSyntheticExport,
  messageIdFor,
} from "../../src/__tests__/fixtures/syntheticExport";
import viberSample from "../../src/__tests__/fixtures/viberSample.json";
import { viberSource } from "../../src/sources/viber";
import { createHandler, MCP_PATH } from "../http";
import { openLibrary, type Library } from "../library";
import { openMcp, PROTOCOL_VERSIONS, type McpEndpoint } from "../mcp";
import {
  searchMessages,
  type ConversationFound,
  type ConversationRead,
  type PersonFound,
  type SearchResult,
} from "../search";
import { skypeExport, store, tempDir, viberExport } from "../testing/synthetic";
import { indexPending } from "../search";

// The MCP endpoint over a temporary library. Every message here is made up: the viewer's
// synthetic Skype export and the Viber exporter's own sample.

const TOKEN = "synthetic-token-0123456789abcdef0123456789";
const ALICE = "viber:tel:+10000000002";
const VIBER_DIRECT = "viber:10";

let dataDir: string;
let library: Library;
let mcp: McpEndpoint;
let handler: ReturnType<typeof createHandler>;

beforeEach(() => {
  dataDir = tempDir("mcp-data");
  library = openLibrary(dataDir);
  mcp = openMcp(library, TOKEN);
  handler = createHandler({ library, mcp });
});
afterEach(() => {
  mcp.close();
  library.close();
  rmSync(dataDir, { recursive: true, force: true });
});

function post(body: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return Promise.resolve(
    handler(
      new Request(`http://localhost${MCP_PATH}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json", ...headers },
        body: typeof body === "string" ? body : JSON.stringify(body),
      }),
    ),
  );
}

interface Reply<T = Record<string, unknown>> {
  result?: T;
  error?: { code: number; message: string };
}

let nextId = 1;
async function rpc<T = Record<string, unknown>>(method: string, params?: unknown): Promise<Reply<T>> {
  const response = await post({ jsonrpc: "2.0", id: nextId++, method, params });
  expect(response.status).toBe(200);
  return (await response.json()) as Reply<T>;
}

interface ToolResults {
  list_archives: {
    archives: { archiveId: string; source: string; label: string | null; messages: number; indexed: boolean }[];
  };
  list_people: { people: PersonFound[] };
  list_conversations: { total: number; conversations: ConversationFound[]; indexing: boolean };
  search_messages: SearchResult;
  read_messages: ConversationRead;
}

interface CallResult {
  content: { type: string; text: string }[];
  structuredContent?: unknown;
  isError?: boolean;
}

async function callTool(name: string, args: Record<string, unknown>): Promise<CallResult> {
  const { result, error } = await rpc<CallResult>("tools/call", { name, arguments: args });
  expect(error).toBeUndefined();
  return result!;
}

/** What a tool found. */
async function call<Name extends keyof ToolResults>(
  name: Name,
  args: Record<string, unknown> = {},
): Promise<ToolResults[Name]> {
  const result = await callTool(name, args);
  expect(result.isError).toBeUndefined();
  // The same thing, as text for older clients and as structured content for newer ones
  expect(JSON.parse(result.content[0].text)).toEqual(result.structuredContent);
  return result.structuredContent as ToolResults[Name];
}

/** What a tool told the assistant was wrong. */
async function refusal(name: keyof ToolResults, args: Record<string, unknown> = {}): Promise<string> {
  const result = await callTool(name, args);
  expect(result.isError).toBe(true);
  return result.content[0].text;
}

describe("the MCP endpoint's door", () => {
  it("is off unless the server is given a token", async () => {
    const without = createHandler({ library });
    for (const method of ["GET", "POST"]) {
      const response = await without(new Request(`http://localhost${MCP_PATH}`, { method }));
      expect(response.status).toBe(404);
      expect(((await response.json()) as { error: string }).error).toContain("CHATLENS_MCP_TOKEN");
    }
  });

  it("refuses a token that is too short to be safe", () => {
    expect(() => openMcp(library, "short")).toThrow("at least 32");
  });

  it("answers only a request with the token", async () => {
    const initialize = { jsonrpc: "2.0", id: 1, method: "initialize", params: {} };
    for (const authorization of [undefined, "", `Bearer ${TOKEN}x`, `Bearer ${TOKEN.slice(1)}`, TOKEN, `Basic ${TOKEN}`]) {
      const response = await handler(
        new Request(`http://localhost${MCP_PATH}`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(authorization === undefined ? {} : { Authorization: authorization }),
          },
          body: JSON.stringify(initialize),
        }),
      );
      expect(response.status).toBe(401);
      expect(response.headers.get("WWW-Authenticate")).toStartWith("Bearer");
    }
    expect((await post(initialize)).status).toBe(200);
  });

  it("turns away another website, even with the token", async () => {
    const body = { jsonrpc: "2.0", id: 1, method: "ping" };
    expect((await post(body, { Origin: "https://example.com" })).status).toBe(403);
    expect((await post(body, { Origin: "http://localhost" })).status).toBe(200);
    // A name the server doesn't go by (DNS rebinding), as for the rest of the server
    const rebound = await handler(
      new Request(`http://attacker.example${MCP_PATH}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
    );
    expect(rebound.status).toBe(403);
  });

  it("speaks JSON over POST, and offers no event stream", async () => {
    const get = await handler(
      new Request(`http://localhost${MCP_PATH}`, { headers: { Authorization: `Bearer ${TOKEN}` } }),
    );
    expect(get.status).toBe(405);
    expect(get.headers.get("Allow")).toBe("POST");
    expect((await post({ jsonrpc: "2.0", id: 1, method: "ping" }, { "Content-Type": "text/plain" })).status).toBe(415);
    const garbled = await post("{not json");
    expect(garbled.status).toBe(400);
    expect(((await garbled.json()) as { error: { code: number } }).error.code).toBe(-32700);
    const tooLong = await post(`{"jsonrpc":"2.0","id":1,"method":"ping","params":{"x":"${"a".repeat(1024 * 1024)}"}}`);
    expect(tooLong.status).toBe(413);
  });
});

describe("the MCP conversation", () => {
  it("starts with the newest version both sides speak, and says how to use the library", async () => {
    const { result } = await rpc<{
      protocolVersion: string;
      capabilities: unknown;
      serverInfo: { name: string };
      instructions: string;
    }>("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "test", version: "0" },
    });
    expect(result!.protocolVersion).toBe("2025-06-18");
    expect(result!.capabilities).toEqual({ tools: { listChanged: false } });
    expect(result!.serverInfo.name).toBe("chatlens");
    expect(result!.instructions).toContain("conversationId");

    // A version it doesn't know gets the newest it does
    expect((await rpc("initialize", { protocolVersion: "1999-01-01" })).result?.protocolVersion).toBe(
      PROTOCOL_VERSIONS[0],
    );
    // And a request in a version it doesn't speak is refused
    expect((await post({ jsonrpc: "2.0", id: 1, method: "ping" }, { "MCP-Protocol-Version": "1999-01-01" })).status).toBe(400);
  });

  it("takes notifications without answering, and answers a batch", async () => {
    const notified = await post({ jsonrpc: "2.0", method: "notifications/initialized" });
    expect(notified.status).toBe(202);
    expect(await notified.text()).toBe("");

    const batch = await post([
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", id: "a", method: "ping" },
      { jsonrpc: "2.0", id: "b", method: "no/such/method" },
      { id: "c", method: "ping" },
    ]);
    expect(await batch.json()).toEqual([
      { jsonrpc: "2.0", id: "a", result: {} },
      { jsonrpc: "2.0", id: "b", error: { code: -32601, message: "Method not found: no/such/method." } },
      { jsonrpc: "2.0", id: "c", error: { code: -32600, message: "Expected a JSON-RPC 2.0 message." } },
    ]);
  });

  it("lists tools that only read", async () => {
    const { result } = await rpc<{
      tools: { name: string; description: string; annotations: unknown; inputSchema: unknown }[];
    }>("tools/list");
    const names = result!.tools.map((tool) => tool.name);
    expect(names).toEqual([
      "list_archives",
      "list_people",
      "list_conversations",
      "search_messages",
      "read_messages",
      "list_findings",
      "list_finding_runs",
    ]);
    for (const tool of result!.tools) {
      expect(tool.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
      expect(tool.inputSchema).toMatchObject({ type: "object", additionalProperties: false });
      expect(tool.description.length).toBeGreaterThan(40);
    }
    expect((await rpc("tools/call", { name: "remove_archive", arguments: {} })).error?.code).toBe(-32602);
  });

  it("tells the assistant what is wrong with its arguments, so it can try again", async () => {
    expect(await refusal("search_messages", { q: "hello" })).toStartWith("Unknown argument: q.");
    expect(await refusal("search_messages", { mine: "yes" })).toBe("mine must be true or false.");
    expect(await refusal("search_messages", { after: "last week" })).toContain("must be a date");
    expect(await refusal("search_messages", { limit: 500 })).toBe("limit must be a whole number from 0 to 100.");
    expect(await refusal("search_messages", { archiveId: "x" })).toContain("archive's ID");
    expect(await refusal("read_messages")).toBe("conversationId is required.");
    expect(await refusal("read_messages", { conversationId: VIBER_DIRECT, start: 0, messageId: "101" })).toBe(
      "Give at most one of messageId, start and after.",
    );
    expect(await refusal("read_messages", { conversationId: "nowhere" })).toContain("No conversation nowhere");
  });
});

/**
 * The Viber sample with one more message from Alice, edited twice: Viber keeps it as the
 * message (900, already with its final text) and a record for each edit (901, 902).
 */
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

describe("the MCP tools", () => {
  it("search messages as the search API does, with the same IDs and links", async () => {
    const viber = await store(library, viberExport(), "Viber");
    await store(library, skypeExport(30), "Skype");

    const found = await call("search_messages", { query: "quarterly" });
    expect(found).toEqual(JSON.parse(JSON.stringify(searchMessages(library, { query: "quarterly" }))));
    expect(found.total).toBe(1);
    expect(found.hits[0]).toMatchObject({
      archiveId: viber.id,
      conversationId: VIBER_DIRECT,
      messageId: "107",
      personKey: ALICE,
      link: "#conversationId=viber%3A10&messageId=107",
    });
  });

  it("pass every limit of a search on", async () => {
    const viber = await store(library, viberExport(), "Viber");
    const skype = await store(library, skypeExport(30), "Skype");

    const same = async (args: Record<string, unknown>, params: Parameters<typeof searchMessages>[1]) => {
      const result = await call("search_messages", args);
      expect(result).toEqual(JSON.parse(JSON.stringify(searchMessages(library, params))));
      return result;
    };
    expect((await same({ person: ALICE }, { person: ALICE })).total).toBeGreaterThan(0);
    expect((await same({ chatWith: OTHER_ID, mine: true }, { chatWith: OTHER_ID, mine: true })).total).toBeGreaterThan(0);
    await same({ mine: false, archiveId: skype.id }, { mine: false, archiveId: Number(skype.id) });
    // An archive's ID may come as a number too
    await same({ archiveId: Number(viber.id) }, { archiveId: Number(viber.id) });
    await same({ conversationId: CONVERSATION_ID, limit: 5, offset: 5 }, { conversationId: CONVERSATION_ID, limit: 5, offset: 5 });
    const stretch = await same(
      { after: "2021-01-01T12:00:00Z", before: "2021-01-02" },
      { after: Date.parse("2021-01-01T12:00:00Z"), before: Date.parse("2021-01-02") },
    );
    expect(stretch.total).toBeGreaterThan(0);
    expect(stretch.total).toBeLessThan(10);
  });

  it("list the archives, the people and the conversations", async () => {
    const viber = await store(library, viberExport(), "Viber");
    const skype = await store(library, skypeExport(30), "Skype");

    const { archives } = await call("list_archives");
    expect(archives.map((archive) => archive.archiveId)).toEqual([skype.id, viber.id]);
    expect(archives[1]).toMatchObject({ source: "viber", label: "Viber", indexed: true });
    expect(archives[1].messages).toBeGreaterThan(0);

    const { people } = await call("list_people", { query: "alice" });
    expect(people.map((person) => person.key)).toEqual([ALICE]);
    expect((await call("list_people", { archiveId: skype.id })).people.map((p) => p.key).sort()).toEqual(
      [OTHER_ID, OWNER_ID].sort(),
    );

    const all = await call("list_conversations");
    expect(all.total).toBe(all.conversations.length);
    const direct = await call("list_conversations", { chatWith: ALICE });
    expect(direct.conversations).toEqual([
      expect.objectContaining({
        archiveId: viber.id,
        conversationId: VIBER_DIRECT,
        kind: "direct",
        withPerson: ALICE,
        link: "#conversationId=viber%3A10",
      }),
    ]);
    // Its count is what read_messages reads
    const read = await call("read_messages", { conversationId: VIBER_DIRECT });
    expect(direct.conversations[0].messages).toBe(read.total);

    const titled = await call("list_conversations", { query: "ALICE EXAMPLE" });
    expect(titled.conversations.map((c) => c.conversationId)).toEqual([VIBER_DIRECT]);
    const paged = await call("list_conversations", { limit: 1, offset: 1 });
    expect(paged.conversations).toEqual([all.conversations[1]]);
  });

  it("read a conversation in the viewer's order, oldest first, a page at a time", async () => {
    await store(library, skypeExport(30), "Skype");

    const newest = await call("read_messages", { conversationId: CONVERSATION_ID, limit: 10 });
    const { total } = newest;
    expect(newest.start).toBe(total - 10);
    expect(newest.messages.at(-1)).toMatchObject({ messageId: messageIdFor(29), text: "Synthetic message number 29" });
    expect(newest.messages.map((m) => m.position)).toEqual(
      Array.from({ length: 10 }, (_, i) => total - 10 + i),
    );

    const first = await call("read_messages", { conversationId: CONVERSATION_ID, start: 0, limit: 10 });
    expect(first.messages[0]).toMatchObject({
      position: 0,
      messageId: messageIdFor(0),
      senderId: OWNER_ID,
      isOwner: true,
      link: `#conversationId=${encodeURIComponent(CONVERSATION_ID)}&messageId=${messageIdFor(0)}`,
    });
    // Every message once, in time order, page after page
    const pages = [first];
    while (pages.at(-1)!.start + 10 < total) {
      pages.push(await call("read_messages", { conversationId: CONVERSATION_ID, start: pages.at(-1)!.start + 10, limit: 10 }));
    }
    const read = pages.flatMap((page) => page.messages);
    expect(read.length).toBe(total);
    const times = read.map((m) => m.timestamp);
    expect(times).toEqual([...times].sort());

    const around = await call("read_messages", { conversationId: CONVERSATION_ID, messageId: messageIdFor(5), limit: 5 });
    expect(around.messages.map((m) => m.messageId)).toEqual(
      [3, 4, 5, 6, 7].map(messageIdFor),
    );
    // Near the start, the message is as near the middle as it can be
    const atStart = await call("read_messages", { conversationId: CONVERSATION_ID, messageId: messageIdFor(0), limit: 5 });
    expect(atStart.start).toBe(0);

    const fromTime = await call("read_messages", {
      conversationId: CONVERSATION_ID,
      after: read[4].timestamp,
      limit: 2,
    });
    expect(fromTime.messages.map((m) => m.messageId)).toEqual([read[4].messageId, read[5].messageId]);
    // Past the end there is nothing more
    expect((await call("read_messages", { conversationId: CONVERSATION_ID, after: "2100-01-01" })).messages).toEqual([]);

    expect(await refusal("read_messages", { conversationId: CONVERSATION_ID, messageId: "no-such" })).toBe(
      `Conversation ${CONVERSATION_ID} has no message no-such.`,
    );
  });

  it("read around a record shown as part of another message, as its link does", async () => {
    await store(library, viberWithEdits(), "Viber");
    await store(library, skypeExport(30), "Skype");

    for (const record of ["901", "902"]) {
      const read = await call("read_messages", { conversationId: VIBER_DIRECT, messageId: record, limit: 3 });
      expect(read.shownAs).toBe("900");
      expect(read.messages.map((m) => m.messageId)).toContain("900");
      expect(read.messages.map((m) => m.messageId)).not.toContain(record);
    }
    // The message itself is found as it is
    expect((await call("read_messages", { conversationId: VIBER_DIRECT, messageId: "900" })).shownAs).toBeUndefined();

    // A Skype translation's other half, either way round
    const { special } = createSyntheticExport(30);
    for (const [record, shown] of [
      [special.ownerTranslationId, special.ownerTranslationOriginalId],
      [special.otherTranslationOriginalId, special.otherTranslationId],
    ]) {
      const read = await call("read_messages", { conversationId: CONVERSATION_ID, messageId: record, limit: 5 });
      expect(read.shownAs).toBe(shown);
      expect(read.messages[2].messageId).toBe(shown);
    }
  });

  it("say when an archive is still being indexed, or a conversation couldn't be", async () => {
    await store(library, viberExport(), "Viber");
    expect(await call("read_messages", { conversationId: VIBER_DIRECT })).toMatchObject({ indexing: false });
    expect((await call("list_conversations")).indexing).toBe(false);

    // As after an upgrade, before the server has indexed the archive again
    library.db.exec("DELETE FROM message_index; DELETE FROM message_index_records; UPDATE archives SET index_version = 0;");
    expect(await call("read_messages", { conversationId: VIBER_DIRECT })).toMatchObject({ total: 0, indexing: true });
    expect((await call("list_conversations")).indexing).toBe(true);
    expect(await refusal("read_messages", { conversationId: VIBER_DIRECT, messageId: "107" })).toContain(
      "still being indexed",
    );

    await indexPending(library);
    expect(await call("read_messages", { conversationId: VIBER_DIRECT, messageId: "107" })).toMatchObject({
      indexing: false,
    });

    // A conversation the index left out has its messages stored, but none to give
    library.db.query("DELETE FROM message_index WHERE conversation_id = ?").run(VIBER_DIRECT);
    const leftOut = await call("read_messages", { conversationId: VIBER_DIRECT });
    expect(leftOut).toMatchObject({ total: 0, indexing: false, notIndexed: true });
    expect((await call("read_messages", { conversationId: "viber:20" })).notIndexed).toBeUndefined();
  });

  it("read a conversation two archives share from the one asked for, or the newest", async () => {
    const older = await store(library, viberExport(), "First export");
    const newer = await store(library, viberExport(), "Second export");

    const read = await call("read_messages", { conversationId: VIBER_DIRECT, messageId: "104", limit: 3 });
    expect(read.archiveId).toBe(newer.id);
    expect(read.otherArchiveIds).toEqual([older.id]);
    expect(read.messages.map((m) => m.messageId)).toEqual(["103", "104", "105"]);

    const chosen = await call("read_messages", { conversationId: VIBER_DIRECT, archiveId: older.id });
    expect(chosen.archiveId).toBe(older.id);
    expect((await call("read_messages", { conversationId: VIBER_DIRECT, archiveId: Number(older.id) })).archiveId).toBe(
      older.id,
    );
    expect(chosen.otherArchiveIds).toEqual([newer.id]);
    for (const archiveId of ["999", 999]) {
      expect(await refusal("read_messages", { conversationId: VIBER_DIRECT, archiveId })).toContain("in that archive");
    }
  });

  it("see what is imported after they were opened, and change nothing", async () => {
    const tables = ["archives", "conversations", "messages", "people", "media", "imports", "message_index", "avatars"];
    const counts = () =>
      tables.map((table) => (library.db.query(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n);

    expect((await call("search_messages", { query: "quarterly" })).total).toBe(0);
    await store(library, viberExport(), "Viber");
    expect((await call("search_messages", { query: "quarterly" })).total).toBe(1);

    const before = counts();
    await call("list_archives");
    await call("list_people");
    await call("list_conversations");
    await call("read_messages", { conversationId: VIBER_DIRECT });
    expect(counts()).toEqual(before);
  });
});

import { Database } from "bun:sqlite";
import { createHash, timingSafeEqual } from "node:crypto";
import { readUpTo } from "./http";
import {
  CATEGORIES,
  CONFIDENCES,
  DEFAULT_FINDINGS_LIMIT,
  FINDINGS_ORDERS,
  MAX_FINDINGS_LIMIT,
  SEVERITIES,
  listFindingRuns,
  listFindings,
  type FindingsOrder,
} from "./findings";
import { describeArchives, parseArchiveId, type Library } from "./library";
import {
  DEFAULT_LIMIT,
  DEFAULT_READ_LIMIT,
  INDEX_VERSION,
  MAX_LIMIT,
  MAX_READ_LIMIT,
  listConversations,
  listPeople,
  parseTime,
  readMessages,
  searchMessages,
} from "./search";

/**
 * The library for an assistant: a read-only MCP endpoint (Model Context Protocol), so a
 * chat assistant can search and read the archives to answer a question about them.
 *
 * It is off unless a token is given (CHATLENS_MCP_TOKEN), and every request must carry
 * that token as a bearer token: the rest of the server has no login. It speaks MCP's
 * Streamable HTTP transport in its simplest form: each POST is one JSON-RPC message (or a
 * batch) and gets its answer as JSON, with no sessions and no event streams.
 *
 * Nothing here can change the library. The tools only call the queries in search.ts,
 * findings.ts and library.ts that read, and they read through a connection of their own that SQLite opens
 * read-only, so a write would fail there even if one were asked for.
 *
 * Every message and conversation is named by the same IDs as ChatLens' links, so what a
 * tool gives can be joined with anything else keyed by them.
 */

/** The protocol versions this endpoint speaks, the newest first. */
export const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"];

/** The shortest token accepted: long enough that it can't be guessed by trying. */
export const MIN_TOKEN_LENGTH = 32;

// A request is a short JSON message; anything longer isn't read
const MAX_REQUEST_BYTES = 1024 * 1024;

export interface McpEndpoint {
  handle(request: Request): Promise<Response>;
  close(): void;
}

const INSTRUCTIONS = `ChatLens keeps a library of chat archives (Skype and Viber exports). Everything here only reads; nothing can be changed.

- An archive is one export, or several exports of the same Viber account merged. Its ID is a number, given as a string.
- A conversation is named by its conversationId and a message by its messageId: the IDs ChatLens' own links carry. Two archives can hold the same conversation (two exports of one account): pass archiveId to choose.
- A person is named by a key from list_people: a Viber contact's phone number (viber:tel:+…), so the same person is found in every Viber archive; a Skype person's Skype ID. A Skype account and a Viber number are never known to be the same person.
- "Owner" is the account an archive was exported from: isOwner marks their own messages.
- Every message has a link (#conversationId=…&messageId=…): add it to the address ChatLens is opened at to show that message there. Quote messages by their link.
- Times are ISO times in UTC. A time you give can be a date (2026-03-01, taken as UTC) or a full ISO time.

Start with list_people or list_conversations to find whose messages to look at, then search_messages, then read_messages to see a message in its context.

The library may also hold findings: what an analysis run outside ChatLens (by a language model) marked in some conversations, such as insults, threats or belittling, each with the words it is about and a reason. For a question about how someone spoke (insulting, threatening, hostile), ask list_findings first, with person set to who wrote the messages. Three things to keep in mind and to tell the user:
- A finding is that analysis' opinion, an indication for a person to check, not a fact. Read the message in its context (read_messages) before leaning on one, and give its link.
- An analysis covers one person's messages in one conversation. list_finding_runs says what was analysed. No findings for someone can mean they were never analysed, not that there is nothing to find: say which.
- When list_findings says runs is 0 the library has no findings at all; search_messages still works.`;

interface Tool {
  name: string;
  title: string;
  description: string;
  inputSchema: { type: "object"; properties: Record<string, unknown>; required?: string[] };
  run(args: Arguments): unknown;
}

/** A tool's arguments wrong in a way the assistant can put right: said back to it as the result. */
class ArgumentError extends Error {}

/** A tool's arguments, each read as the kind of value it must be. */
class Arguments {
  constructor(
    private readonly values: Record<string, unknown>,
    accepted: string[],
  ) {
    const unknown = Object.keys(values).filter((name) => !accepted.includes(name));
    if (unknown.length > 0) {
      throw new ArgumentError(
        `Unknown argument${unknown.length === 1 ? "" : "s"}: ${unknown.join(", ")}. ` +
          (accepted.length > 0 ? `This tool takes: ${accepted.join(", ")}.` : "This tool takes none."),
      );
    }
  }

  private given(name: string): unknown {
    const value = this.values[name];
    return value === null ? undefined : value;
  }

  text(name: string): string | undefined {
    const value = this.given(name);
    if (value === undefined) return undefined;
    if (typeof value !== "string") throw new ArgumentError(`${name} must be a string.`);
    return value;
  }

  requiredText(name: string): string {
    const value = this.text(name);
    if (value === undefined || value === "") throw new ArgumentError(`${name} is required.`);
    return value;
  }

  flag(name: string): boolean | undefined {
    const value = this.given(name);
    if (value === undefined) return undefined;
    if (typeof value !== "boolean") throw new ArgumentError(`${name} must be true or false.`);
    return value;
  }

  count(name: string, max = Number.MAX_SAFE_INTEGER): number | undefined {
    const value = this.given(name);
    if (value === undefined) return undefined;
    if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > max) {
      throw new ArgumentError(
        `${name} must be a whole number${max === Number.MAX_SAFE_INTEGER ? ", 0 or more" : ` from 0 to ${max}`}.`,
      );
    }
    return value;
  }

  /** One of a few words; case doesn't matter. */
  choice<Choice extends string>(name: string, choices: readonly Choice[]): Choice | undefined {
    const value = this.text(name)?.trim().toLowerCase();
    if (value === undefined) return undefined;
    if (!(choices as readonly string[]).includes(value)) {
      throw new ArgumentError(`${name} must be one of: ${choices.join(", ")}.`);
    }
    return value as Choice;
  }

  /** A list of words, or one word alone. */
  texts(name: string): string[] | undefined {
    const value = this.given(name);
    if (value === undefined) return undefined;
    const list = Array.isArray(value) ? value : [value];
    if (list.some((item) => typeof item !== "string")) {
      throw new ArgumentError(`${name} must be a list of strings.`);
    }
    return list as string[];
  }

  time(name: string): number | undefined {
    const value = this.text(name);
    const time = parseTime(value);
    if (time === null) throw new ArgumentError(`${name} must be a date (2026-03-01) or an ISO time.`);
    return time;
  }

  archive(name: string): number | undefined {
    const value = this.given(name);
    if (value === undefined) return undefined;
    const id = typeof value === "string" || typeof value === "number" ? parseArchiveId(String(value)) : null;
    if (id === null) throw new ArgumentError(`${name} must be an archive's ID, from list_archives.`);
    return id;
  }
}

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

const string = (description: string) => ({ type: "string", description });
const ARCHIVE_ID = string("Only this archive (its ID from list_archives).");
const LIMIT = (fallback: number, max: number) => ({
  type: "integer",
  minimum: 1,
  maximum: max,
  description: `How many to return: ${fallback} unless said, ${max} at most.`,
});
const OFFSET = { type: "integer", minimum: 0, description: "How many to skip, to page through the rest." };

function tools(library: Library): Tool[] {
  return [
    {
      name: "list_archives",
      title: "List archives",
      description:
        "The archives in the library, the most recently changed first: each one's ID, source (skype or viber), label, owner, when it was exported, and how many conversations and messages it holds. indexed is false while an archive is still being indexed: until then a search may miss its messages.",
      inputSchema: { type: "object", properties: {} },
      run: () => {
        const indexVersions = new Map(
          (library.db.query("SELECT id, index_version FROM archives").values() as [number, number][]).map(
            ([id, version]) => [String(id), version],
          ),
        );
        return {
          archives: describeArchives(library).map((archive) => ({
            archiveId: archive.id,
            source: archive.source,
            label: archive.label ?? null,
            ownerId: archive.ownerId,
            exportedAt: archive.exportedAt,
            conversations: archive.conversations,
            messages: archive.messages,
            indexed: indexVersions.get(archive.id) === INDEX_VERSION,
          })),
        };
      },
    },
    {
      name: "list_people",
      title: "List people",
      description:
        "The people who sent messages, those with the most first: each one's key (what search_messages takes as person and chatWith), name, number, how many messages they sent, their newest message's time and the archives they are in. The owner of each archive is listed too, with isOwner.",
      inputSchema: {
        type: "object",
        properties: {
          query: string("Only people whose name, number or key has this (case and accents don't matter)."),
          archiveId: ARCHIVE_ID,
          limit: LIMIT(100, 1000),
        },
      },
      run: (args) => ({
        people: listPeople(library, {
          query: args.text("query"),
          archiveId: args.archive("archiveId"),
          limit: args.count("limit", 1000),
        }),
      }),
    },
    {
      name: "list_conversations",
      title: "List conversations",
      description:
        "The conversations, the most recently active first: each one's archive, conversationId, title, kind (direct, group, community or service, where the source says), how many messages it has, its newest message's time and its link. In a chat with one other person, withPerson is that person's key. total says how many match in all. indexing is true while some archive is still being indexed: until then its counts may be short.",
      inputSchema: {
        type: "object",
        properties: {
          query: string("Only conversations whose title has this (case and accents don't matter)."),
          archiveId: ARCHIVE_ID,
          chatWith: string("Only the chats between the owner and this person (a key from list_people)."),
          limit: LIMIT(50, 200),
          offset: OFFSET,
        },
      },
      run: (args) =>
        listConversations(library, {
          query: args.text("query"),
          archiveId: args.archive("archiveId"),
          chatWith: args.text("chatWith"),
          limit: args.count("limit", 200),
          offset: args.count("offset"),
        }),
    },
    {
      name: "search_messages",
      title: "Search messages",
      description:
        "Finds messages across every archive and conversation, newest first. Each hit has its archive, conversation and title, messageId, timestamp, sender (senderName, personKey, isOwner), its text (or the part around the first word found, with textCut) and its link. A message is also found by the message it quotes or an earlier wording of it; foundIn then gives that text. total says how many match in all. Without query, every message the other limits allow is listed, which is how to read what someone wrote in a given stretch of time. The sender's name is not searched: use person.",
      inputSchema: {
        type: "object",
        properties: {
          query: string(
            'Words to find, every one, in any order; part of a word counts. Words between double quotes are found together, as written ("see you soon"). Case and accents don\'t matter.',
          ),
          person: string("Only messages this person sent, in any chat (a key from list_people)."),
          chatWith: string("Only the chat between the owner and this person, both sides (a key from list_people)."),
          mine: { type: "boolean", description: "true: only the owner's own messages; false: only other people's." },
          archiveId: ARCHIVE_ID,
          conversationId: string("Only this conversation."),
          after: string("Only messages at or after this time: a date (2026-03-01, UTC) or an ISO time."),
          before: string("Only messages before this time: a date (2026-03-01, UTC) or an ISO time."),
          limit: LIMIT(DEFAULT_LIMIT, MAX_LIMIT),
          offset: OFFSET,
        },
      },
      run: (args) =>
        searchMessages(library, {
          query: args.text("query"),
          person: args.text("person"),
          chatWith: args.text("chatWith"),
          mine: args.flag("mine"),
          archiveId: args.archive("archiveId"),
          conversationId: args.text("conversationId"),
          after: args.time("after"),
          before: args.time("before"),
          limit: args.count("limit", MAX_LIMIT),
          offset: args.count("offset"),
        }),
    },
    {
      name: "read_messages",
      title: "Read messages",
      description:
        "Reads a conversation's messages in order, oldest first, as ChatLens shows them: around a message (messageId, which is then in the middle), from a position or a time on, or else the newest. Each message has its position (0 is the oldest), so the next page starts at start + limit and the one before at start - limit. total says how many messages the conversation has. messageId may name a record ChatLens shows as part of another message (a Viber edit record, as links can): shownAs then gives that message's ID. When other archives hold the same conversation, otherArchiveIds lists them. indexing is true while the archive is still being indexed, and its messages may be missing; notIndexed says the conversation's messages couldn't be read for the index.",
      inputSchema: {
        type: "object",
        properties: {
          conversationId: string("The conversation to read."),
          archiveId: string(
            "The archive to read it from. Without it, the most recently changed archive that has the conversation (and the message) is read.",
          ),
          messageId: string("Read the messages around this one."),
          start: { type: "integer", minimum: 0, description: "Read from this position on (0 is the oldest)." },
          after: string("Read from the first message at or after this time: a date (2026-03-01, UTC) or an ISO time."),
          limit: LIMIT(DEFAULT_READ_LIMIT, MAX_READ_LIMIT),
        },
        required: ["conversationId"],
      },
      run: (args) => {
        const conversationId = args.requiredText("conversationId");
        const messageId = args.text("messageId");
        const start = args.count("start");
        const after = args.time("after");
        const archiveId = args.archive("archiveId");
        if ([messageId, start, after].filter((value) => value !== undefined).length > 1) {
          throw new ArgumentError("Give at most one of messageId, start and after.");
        }
        const read = readMessages(library, {
          conversationId,
          archiveId,
          messageId,
          start,
          after,
          limit: args.count("limit", MAX_READ_LIMIT),
        });
        if ("missing" in read) {
          throw new ArgumentError(
            read.missing === "conversation"
              ? `No conversation ${conversationId}${archiveId === undefined ? "" : " in that archive"}. list_conversations gives the IDs.`
              : read.indexing
                ? `Conversation ${conversationId} has no message ${messageId} yet: its archive is still being indexed. Try again in a little while.`
                : `Conversation ${conversationId} has no message ${messageId}.`,
          );
        }
        return read;
      },
    },
    {
      name: "list_findings",
      title: "List findings",
      description:
        "What an analysis run outside ChatLens marked in messages: the gravest first. Each finding has its category, severity and confidence (the analysis' own labels), the quote it is about (the message's own words), the analysis' reason and caveat, the time and sender, and, when the library has the message (inLibrary), its archive, conversation, messageId, personKey and link, which read_messages takes. total, bySeverity and byCategory count everything that matches, not only the page given. Findings are a model's opinion for a person to check, not facts, and only cover what was analysed (list_finding_runs): runs is 0 when the library holds no findings. person, mine and archiveId leave out findings whose message the library doesn't have.",
      inputSchema: {
        type: "object",
        properties: {
          person: string("Only findings about messages this person sent (a key from list_people)."),
          mine: { type: "boolean", description: "true: only about the owner's own messages; false: only about other people's." },
          archiveId: ARCHIVE_ID,
          conversationId: string("Only this conversation."),
          run: string("Only this analysis run (its name from list_finding_runs)."),
          categories: {
            type: "array",
            items: { type: "string" },
            description: `Only these categories. The analysis uses: ${CATEGORIES.join(", ")}.`,
          },
          severities: {
            type: "array",
            items: { type: "string", enum: SEVERITIES },
            description: "Only these severities.",
          },
          minConfidence: {
            type: "string",
            enum: CONFIDENCES,
            description: "Only findings the analysis was at least this sure of.",
          },
          query: string(
            "Words to find in the quote or the reason, every one; part of a word counts. Case and accents don't matter.",
          ),
          after: string("Only messages at or after this time: a date (2026-03-01, UTC) or an ISO time."),
          before: string("Only messages before this time: a date (2026-03-01, UTC) or an ISO time."),
          order: {
            type: "string",
            enum: FINDINGS_ORDERS,
            description: "severity (unless said): by severity, then category, then confidence, then time. Or newest, or oldest.",
          },
          limit: LIMIT(DEFAULT_FINDINGS_LIMIT, MAX_FINDINGS_LIMIT),
          offset: OFFSET,
        },
      },
      run: (args) =>
        listFindings(library, {
          person: args.text("person"),
          mine: args.flag("mine"),
          archiveId: args.archive("archiveId"),
          conversationId: args.text("conversationId"),
          run: args.text("run"),
          categories: args.texts("categories"),
          severities: args.texts("severities"),
          minConfidence: args.choice("minConfidence", CONFIDENCES),
          query: args.text("query"),
          after: args.time("after"),
          before: args.time("before"),
          order: args.choice<FindingsOrder>("order", FINDINGS_ORDERS),
          limit: args.count("limit", MAX_FINDINGS_LIMIT),
          offset: args.count("offset"),
        }),
    },
    {
      name: "list_finding_runs",
      title: "List analysis runs",
      description:
        "The analysis runs whose findings the library holds: each one's name (what list_findings takes as run), the sources and conversations its findings are about, how many findings it has by severity, and when it was made and read. A run covers one person's messages in one conversation, so this says what has been analysed at all. A run that found nothing is listed with 0 findings.",
      inputSchema: { type: "object", properties: {} },
      run: () => ({ runs: listFindingRuns(library) }),
    },
  ];
}

// JSON-RPC's own error codes
const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;

type Id = string | number;

interface RpcMessage {
  jsonrpc?: unknown;
  id?: unknown;
  method?: unknown;
  params?: unknown;
}

const NO_STORE = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...NO_STORE, "Content-Type": "application/json; charset=utf-8", ...headers },
  });
}

const rpcError = (id: Id | null, code: number, message: string) => ({
  jsonrpc: "2.0",
  id,
  error: { code, message },
});

const digest = (text: string) => createHash("sha256").update(text).digest();

/**
 * The endpoint over a library. It reads through a read-only connection of its own, which
 * close() closes.
 */
export function openMcp(library: Library, token: string): McpEndpoint {
  if (token.length < MIN_TOKEN_LENGTH) {
    throw new Error(`The MCP token must be at least ${MIN_TOKEN_LENGTH} characters long.`);
  }
  const db = new Database(library.db.filename, { readonly: true, strict: true });
  const reader: Library = { ...library, db, close: () => db.close() };
  const toolList = tools(reader);
  const expected = digest(`Bearer ${token}`);

  // Compared as digests, so the time taken says nothing about the token
  const authorized = (header: string | null) => header !== null && timingSafeEqual(digest(header), expected);

  function callTool(params: Record<string, unknown>): unknown {
    const tool = toolList.find((candidate) => candidate.name === params.name);
    if (!tool) return null;
    const given = params.arguments ?? {};
    let result: unknown;
    try {
      if (typeof given !== "object" || Array.isArray(given)) throw new ArgumentError("arguments must be an object.");
      result = tool.run(new Arguments(given as Record<string, unknown>, Object.keys(tool.inputSchema.properties)));
    } catch (error) {
      if (!(error instanceof ArgumentError)) {
        console.error(`[mcp] ${tool.name} failed:`, error);
      }
      return {
        content: [{ type: "text", text: error instanceof ArgumentError ? error.message : "The tool failed." }],
        isError: true,
      };
    }
    return { content: [{ type: "text", text: JSON.stringify(result) }], structuredContent: result };
  }

  /** The answer to one message, or null for a notification (or a client's answer), which gets none. */
  function answer(message: RpcMessage): unknown {
    if (!message || typeof message !== "object" || Array.isArray(message)) {
      return rpcError(null, INVALID_REQUEST, "Expected a JSON-RPC message.");
    }
    const hasId = typeof message.id === "string" || typeof message.id === "number";
    const id = hasId ? (message.id as Id) : null;
    if (message.jsonrpc !== "2.0" || (message.id !== undefined && !hasId)) {
      return rpcError(id, INVALID_REQUEST, "Expected a JSON-RPC 2.0 message.");
    }
    if (typeof message.method !== "string") {
      // An answer from the client: this server asks it nothing, so there is nothing to do
      if (hasId && ("result" in message || "error" in message)) return null;
      return rpcError(id, INVALID_REQUEST, "Expected a method.");
    }
    if (!hasId) return null;

    const params = (message.params ?? {}) as Record<string, unknown>;
    if (typeof params !== "object" || Array.isArray(params)) {
      return rpcError(id, INVALID_PARAMS, "params must be an object.");
    }
    const ok = (result: unknown) => ({ jsonrpc: "2.0", id, result });

    switch (message.method) {
      case "initialize": {
        const asked = params.protocolVersion;
        return ok({
          protocolVersion:
            typeof asked === "string" && PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "chatlens", title: "ChatLens", version: "1.0.0" },
          instructions: INSTRUCTIONS,
        });
      }
      case "ping":
        return ok({});
      case "tools/list":
        return ok({
          tools: toolList.map(({ name, title, description, inputSchema }) => ({
            name,
            title,
            description,
            inputSchema: { ...inputSchema, additionalProperties: false },
            annotations: { title, ...READ_ONLY },
          })),
        });
      case "tools/call": {
        const result = callTool(params);
        return result === null
          ? rpcError(id, INVALID_PARAMS, `Unknown tool: ${String(params.name)}.`)
          : ok(result);
      }
      default:
        return rpcError(id, METHOD_NOT_FOUND, `Method not found: ${message.method}.`);
    }
  }

  async function handle(request: Request): Promise<Response> {
    if (!authorized(request.headers.get("Authorization"))) {
      return jsonResponse({ error: "This needs the MCP token, as a bearer token." }, 401, {
        "WWW-Authenticate": 'Bearer realm="chatlens"',
      });
    }
    // A browser always says which page a request comes from: only ChatLens' own may ask
    const origin = request.headers.get("Origin");
    if (origin !== null) {
      let host: string | null = null;
      try {
        host = new URL(origin).host;
      } catch {
        // Not an address: refused below
      }
      if (host !== (request.headers.get("Host") ?? new URL(request.url).host)) {
        return jsonResponse({ error: "This request comes from another website." }, 403);
      }
    }
    // No event stream is offered, and there are no sessions to end
    if (request.method !== "POST") {
      return new Response("Method not allowed", { status: 405, headers: { ...NO_STORE, Allow: "POST" } });
    }
    const version = request.headers.get("MCP-Protocol-Version");
    if (version !== null && !PROTOCOL_VERSIONS.includes(version)) {
      return jsonResponse(rpcError(null, INVALID_REQUEST, `Unsupported protocol version: ${version}.`), 400);
    }
    if (!(request.headers.get("Content-Type") ?? "").toLowerCase().startsWith("application/json")) {
      return jsonResponse(rpcError(null, INVALID_REQUEST, "Expected application/json."), 415);
    }

    const bytes = await readUpTo(request, MAX_REQUEST_BYTES);
    if (bytes === null) return jsonResponse(rpcError(null, INVALID_REQUEST, "The request is too long."), 413);
    let body: unknown;
    try {
      body = JSON.parse(new TextDecoder().decode(bytes));
    } catch {
      return jsonResponse(rpcError(null, PARSE_ERROR, "The request isn't JSON."), 400);
    }

    if (Array.isArray(body)) {
      if (body.length === 0) return jsonResponse(rpcError(null, INVALID_REQUEST, "The batch is empty."), 400);
      const answers = body.map((message) => answer(message as RpcMessage)).filter((reply) => reply !== null);
      return answers.length === 0 ? new Response(null, { status: 202, headers: NO_STORE }) : jsonResponse(answers);
    }
    const reply = answer(body as RpcMessage);
    return reply === null ? new Response(null, { status: 202, headers: NO_STORE }) : jsonResponse(reply);
  }

  return {
    handle: async (request) => {
      try {
        return await handle(request);
      } catch (error) {
        console.error("[mcp] Request failed:", error);
        return jsonResponse(rpcError(null, -32603, "Internal error"), 500);
      }
    },
    close: () => db.close(),
  };
}

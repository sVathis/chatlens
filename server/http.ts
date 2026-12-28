import { existsSync, statSync } from "node:fs";
import { isIP } from "node:net";
import { hostname } from "node:os";
import { resolve, sep } from "node:path";
import { MAX_AVATAR_BYTES } from "../src/model/chat";
import { isStorableKey, listAvatars, putAvatar, readAvatar, removeAvatar } from "./avatars";
import {
  CONFIDENCES,
  FINDINGS_ORDERS,
  findingsOfConversation,
  listFindingRuns,
  listFindings,
  scanFindings,
  type FindingsOrder,
} from "./findings";
import { ImportError, previewImport, runImport } from "./importer";
import {
  describeArchives,
  findMedia,
  listArchives,
  parseArchiveId,
  readArchive,
  readConversationJson,
  removeArchive,
  type Library,
} from "./library";
import type { McpEndpoint } from "./mcp";
import { listPeople, parseTime, searchMessages } from "./search";
import { scanSources, type SourceRoots } from "./sources";

/** What `GET /api/health` answers, which is how the app tells a ChatLens server from any other. */
export const HEALTH = { app: "chatlens", api: 1 } as const;

export interface ServerOptions {
  library: Library;
  /** The built app (vite's `dist`), served for everything outside /api. Optional. */
  staticDir?: string;
  /** The folders exports are imported from. Without any, nothing can be imported. */
  sources?: SourceRoots;
  /** Names the server answers to, beyond its addresses and its own name (see isKnownHost). */
  allowedHosts?: string[];
  /** The read-only MCP endpoint, served at MCP_PATH when given (see mcp.ts). */
  mcp?: McpEndpoint;
  /** The folder analysis findings are read from (see findings.ts). Without one there are none. */
  findingsDir?: string;
}

/** Where the MCP endpoint is served. */
export const MCP_PATH = "/mcp";

/**
 * Whether a request was addressed to this server by a name it goes by. There is no login,
 * so what protects the library from a website open in a browser on the same network is
 * that the site is another origin. DNS rebinding gets round that: the site's own name is
 * made to resolve to this server, and the browser then takes the server for the site.
 * Such a request still carries the site's name in its Host header, which is how it is
 * told. The server answers to:
 * - an IP address (a name can't be rebound to an address typed as an address);
 * - localhost, and this machine's own name (also as name.local);
 * - any name listed in `allowed` ("*" for every name, which gives the protection up).
 */
export function isKnownHost(host: string, allowed: string[]): boolean {
  if (allowed.includes("*")) return true;
  // Without the port; an IPv6 address comes in brackets
  const bracketed = /^\[([^\]]*)\](?::\d+)?$/.exec(host);
  const name = (bracketed ? bracketed[1] : host.split(":")[0]).toLowerCase();
  if (name === "localhost") return true;
  // An address proper, not something written to look like one
  if (bracketed ? isIP(name) === 6 : isIP(name) === 4) return true;
  const own = hostname().toLowerCase();
  if (own && (name === own || name === `${own}.local`)) return true;
  return allowed.some((entry) => entry.trim().toLowerCase() === name);
}

/** The header the app sends with every request that changes the library (see isOwnRequest). */
export const WRITE_HEADER = "X-ChatLens";

// Nothing the API says should be kept by a browser or a proxy: it is private, and it changes
const API_HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
};

function json(body: unknown, status = 200): Response {
  return jsonText(JSON.stringify(body), status);
}

function jsonText(text: string, status = 200): Response {
  return new Response(text, {
    status,
    headers: { ...API_HEADERS, "Content-Type": "application/json; charset=utf-8" },
  });
}

const notFound = (what: string) => json({ error: `${what} not found` }, 404);

/**
 * The types a browser may show in place. Media comes from chat exports, so anything else
 * (HTML, SVG, scripts, unknown files) is only ever offered as a download.
 */
const INLINE_TYPES: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
  mp4: "video/mp4",
  m4v: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
  avi: "video/x-msvideo",
  "3gp": "video/3gpp",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  aac: "audio/aac",
  ogg: "audio/ogg",
  opus: "audio/ogg",
  wav: "audio/wav",
  amr: "audio/amr",
  json: "application/json; charset=utf-8",
};

function extensionOf(key: string): string {
  const name = key.slice(key.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  return dot === -1 ? "" : name.slice(dot + 1).toLowerCase();
}

/** The part of a file a `Range` header asks for; "invalid" when it can't be given. */
function parseRange(header: string, size: number): { start: number; end: number } | "invalid" {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match || (match[1] === "" && match[2] === "")) return "invalid";

  let start: number;
  let end: number;
  if (match[1] === "") {
    // The last N bytes
    const length = Number(match[2]);
    if (length === 0) return "invalid";
    start = Math.max(0, size - length);
    end = size - 1;
  } else {
    start = Number(match[1]);
    end = match[2] === "" ? size - 1 : Math.min(Number(match[2]), size - 1);
  }
  return start > end || start >= size ? "invalid" : { start, end };
}

function serveMedia(request: Request, file: string, key: string): Response {
  let stat;
  try {
    stat = statSync(file);
  } catch {
    return notFound("Media file");
  }
  const size = stat.size;
  const type = INLINE_TYPES[extensionOf(key)];
  const etag = `"${size.toString(36)}-${Math.floor(stat.mtimeMs).toString(36)}"`;
  const headers: Record<string, string> = {
    "Content-Type": type ?? "application/octet-stream",
    "Content-Disposition": type ? "inline" : "attachment",
    "X-Content-Type-Options": "nosniff",
    // Should a browser ever open one as a page, it gets no scripts and no origin
    "Content-Security-Policy": "default-src 'none'; sandbox",
    "Accept-Ranges": "bytes",
    // Kept by the browser, but checked each time: a re-import may replace the file
    "Cache-Control": "private, no-cache",
    ETag: etag,
  };

  if (request.headers.get("If-None-Match") === etag) {
    return new Response(null, { status: 304, headers });
  }

  const head = request.method === "HEAD";
  const rangeHeader = request.headers.get("Range");
  if (rangeHeader) {
    const range = parseRange(rangeHeader, size);
    if (range === "invalid") {
      return new Response(null, {
        status: 416,
        headers: { ...headers, "Content-Range": `bytes */${size}` },
      });
    }
    const { start, end } = range;
    return new Response(head ? null : Bun.file(file).slice(start, end + 1), {
      status: 206,
      headers: {
        ...headers,
        "Content-Range": `bytes ${start}-${end}/${size}`,
        "Content-Length": String(end - start + 1),
      },
    });
  }

  return new Response(head ? null : Bun.file(file), {
    headers: { ...headers, "Content-Length": String(size) },
  });
}

/** A contact picture, as the type the server took from its file signature when storing it. */
function servePicture(
  request: Request,
  picture: { mime: string; bytes: Uint8Array; updatedAt: string },
): Response {
  // Of the picture's own bytes: two pictures are never taken for one, however alike in
  // size and however close together they were stored
  const etag = `"${new Bun.CryptoHasher("sha256").update(picture.bytes).digest("hex")}"`;
  const headers: Record<string, string> = {
    "Content-Type": picture.mime,
    "Content-Disposition": "inline",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox",
    // Checked each time: the picture under a key can be changed, from any browser
    "Cache-Control": "private, no-cache",
    ETag: etag,
  };
  if (request.headers.get("If-None-Match") === etag) return new Response(null, { status: 304, headers });
  return new Response(request.method === "HEAD" ? null : picture.bytes, {
    headers: { ...headers, "Content-Length": String(picture.bytes.length) },
  });
}

const PICTURE_REFUSALS: Record<string, [number, string]> = {
  key: [400, "A picture needs a key, and one that isn't only good for a single page."],
  empty: [400, "The picture is empty."],
  "too-large": [413, `A picture can be ${Math.round(MAX_AVATAR_BYTES / (1024 * 1024))} MB at most.`],
  "not-a-picture": [415, "That isn't a picture ChatLens can keep (PNG, JPEG, GIF, WebP, AVIF or BMP)."],
};

/**
 * A request's body, or null once it turns out longer than `limit`: it is read piece by
 * piece and dropped there, so a body of any length costs the server no more than the
 * limit in memory.
 */
export async function readUpTo(request: Request, limit: number): Promise<Uint8Array | null> {
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  const pieces: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.length;
    if (length > limit) {
      await reader.cancel().catch(() => {});
      return null;
    }
    pieces.push(value);
  }
  const bytes = new Uint8Array(length);
  let at = 0;
  for (const piece of pieces) {
    bytes.set(piece, at);
    at += piece.length;
  }
  return bytes;
}

/** Storing and removing contact pictures. */
async function handleAvatarWrite(request: Request, url: URL, library: Library): Promise<Response> {
  const key = url.searchParams.get("key");

  if (request.method === "DELETE") {
    if (!isStorableKey(key)) return json({ error: PICTURE_REFUSALS.key[1] }, 400);
    removeAvatar(library, key);
    return json({ removed: key });
  }

  if (request.method === "PUT") {
    // A key nothing may be stored under: refused before any of the body is read
    if (!isStorableKey(key)) return json({ error: PICTURE_REFUSALS.key[1] }, 400);
    // Said to be too large: not read at all
    if (Number(request.headers.get("Content-Length") ?? 0) > MAX_AVATAR_BYTES) {
      return json({ error: PICTURE_REFUSALS["too-large"][1] }, 413);
    }
    // Not said, or said wrongly: read only as far as the limit, and no further
    const bytes = await readUpTo(request, MAX_AVATAR_BYTES);
    if (bytes === null) return json({ error: PICTURE_REFUSALS["too-large"][1] }, 413);
    const result = putAvatar(library, key, bytes);
    if ("refused" in result) {
      const [status, error] = PICTURE_REFUSALS[result.refused];
      return json({ error }, status);
    }
    return json(result.stored);
  }

  return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, HEAD, PUT, DELETE" } });
}

/** A count from a request: undefined when not given, null when it isn't one. */
function wholeNumber(text: string | null): number | undefined | null {
  if (text === null) return undefined;
  return /^[0-9]{1,9}$/.test(text) ? Number(text) : null;
}

/**
 * GET /api/search: messages across the library, newest first (see SearchParams).
 *   q             words to find; "words in quotes" together
 *   archive       only this archive
 *   conversation  only this conversation
 *   person        only messages this person sent (a key from /api/people)
 *   with          only the chat with this person, both sides (a key from /api/people)
 *   mine          true for the owner's own messages only, false for other people's
 *   after, before a date or an ISO time: at or after, and before
 *   limit, offset which of the matches to return
 */
function handleSearch(url: URL, library: Library): Response {
  const param = (name: string) => url.searchParams.get(name);
  const refuse = (error: string) => json({ error }, 400);

  const archive = param("archive");
  const archiveId = archive === null ? undefined : parseArchiveId(archive);
  if (archiveId === null) return refuse("archive must be an archive's ID.");

  const mine = param("mine");
  if (mine !== null && mine !== "true" && mine !== "false") return refuse("mine must be true or false.");

  const [after, before] = [parseTime(param("after")), parseTime(param("before"))];
  if (after === null || before === null) {
    return refuse("after and before must be a date (2026-03-01) or an ISO time.");
  }
  const [limit, offset] = [wholeNumber(param("limit")), wholeNumber(param("offset"))];
  if (limit === null || offset === null) return refuse("limit and offset must be whole numbers.");

  return json(
    searchMessages(library, {
      query: param("q") ?? undefined,
      archiveId,
      conversationId: param("conversation") ?? undefined,
      person: param("person") ?? undefined,
      chatWith: param("with") ?? undefined,
      mine: mine === null ? undefined : mine === "true",
      after,
      before,
      limit,
      offset,
    }),
  );
}

/**
 * GET /api/findings: what an analysis marked in messages, the gravest first (see
 * FindingsParams).
 *   person        only about messages this person sent (a key from /api/people)
 *   mine          true for the owner's own messages only, false for other people's
 *   archive       only messages in this archive
 *   conversation  only this conversation
 *   run           only this analysis run (a name from /api/findings/runs)
 *   category, severity   only these; several are given with commas
 *   confidence    at least this sure: high, medium or low
 *   q             words to find in the quote or the reason
 *   after, before a date or an ISO time: at or after, and before
 *   order         severity (unless said), newest or oldest
 *   limit, offset which of the matches to return
 */
function handleFindings(url: URL, library: Library): Response {
  const param = (name: string) => url.searchParams.get(name);
  const refuse = (error: string) => json({ error }, 400);
  const list = (name: string) => param(name)?.split(",").map((part) => part.trim()).filter(Boolean);

  const archive = param("archive");
  const archiveId = archive === null ? undefined : parseArchiveId(archive);
  if (archiveId === null) return refuse("archive must be an archive's ID.");

  const mine = param("mine");
  if (mine !== null && mine !== "true" && mine !== "false") return refuse("mine must be true or false.");

  const confidence = param("confidence")?.trim().toLowerCase();
  if (confidence !== undefined && !CONFIDENCES.includes(confidence)) {
    return refuse(`confidence must be one of: ${CONFIDENCES.join(", ")}.`);
  }
  const order = (param("order") ?? undefined) as FindingsOrder | undefined;
  if (order !== undefined && !FINDINGS_ORDERS.includes(order)) {
    return refuse(`order must be one of: ${FINDINGS_ORDERS.join(", ")}.`);
  }
  const [after, before] = [parseTime(param("after")), parseTime(param("before"))];
  if (after === null || before === null) {
    return refuse("after and before must be a date (2026-03-01) or an ISO time.");
  }
  const [limit, offset] = [wholeNumber(param("limit")), wholeNumber(param("offset"))];
  if (limit === null || offset === null) return refuse("limit and offset must be whole numbers.");

  return json(
    listFindings(library, {
      person: param("person") ?? undefined,
      mine: mine === null ? undefined : mine === "true",
      archiveId,
      conversationId: param("conversation") ?? undefined,
      run: param("run") ?? undefined,
      categories: list("category"),
      severities: list("severity"),
      minConfidence: confidence,
      query: param("q") ?? undefined,
      after,
      before,
      order,
      limit,
      offset,
    }),
  );
}

function handleApi(request: Request, url: URL, library: Library): Response {
  const path = url.pathname.slice("/api/".length).split("/");

  if (path.length === 1 && path[0] === "health") return json(HEALTH);

  if (path[0] === "avatars") {
    if (path.length === 1) return json(listAvatars(library));
    if (path.length === 2 && path[1] === "picture") {
      const key = url.searchParams.get("key");
      const picture = key === null ? null : readAvatar(library, key);
      return picture ? servePicture(request, picture) : notFound("Picture");
    }
    return notFound("Endpoint");
  }

  if (path.length === 1 && path[0] === "search") return handleSearch(url, library);
  if (path[0] === "findings") {
    if (path.length === 1) return handleFindings(url, library);
    if (path.length === 2 && path[1] === "runs") return json({ runs: listFindingRuns(library) });
    return notFound("Endpoint");
  }
  if (path.length === 1 && path[0] === "people") {
    const archive = url.searchParams.get("archive");
    const archiveId = archive === null ? undefined : parseArchiveId(archive);
    if (archiveId === null) return json({ error: "archive must be an archive's ID." }, 400);
    const limit = wholeNumber(url.searchParams.get("limit"));
    if (limit === null) return json({ error: "limit must be a whole number." }, 400);
    return json(listPeople(library, { query: url.searchParams.get("q") ?? undefined, archiveId, limit }));
  }

  if (path[0] !== "archives") return notFound("Endpoint");
  if (path.length === 1) {
    const conversation = url.searchParams.get("conversation") ?? undefined;
    // A message is only looked for within a conversation
    const message =
      conversation === undefined ? undefined : (url.searchParams.get("message") ?? undefined);
    return json(listArchives(library, conversation, message));
  }

  const archiveId = parseArchiveId(path[1]);
  if (archiveId === null) return notFound("Archive");

  if (path.length === 2) {
    const archive = readArchive(library, archiveId);
    return archive ? json(archive) : notFound("Archive");
  }

  // IDs and keys from exports hold slashes, colons and more, so they travel as parameters
  if (path.length === 3 && path[2] === "conversation") {
    const conversationId = url.searchParams.get("id");
    const body =
      conversationId === null ? null : readConversationJson(library, archiveId, conversationId);
    return body === null ? notFound("Conversation") : jsonText(body);
  }

  // What analyses marked in this conversation's messages, by message ID
  if (path.length === 3 && path[2] === "findings") {
    const conversationId = url.searchParams.get("id");
    return conversationId === null
      ? notFound("Conversation")
      : json({ findings: findingsOfConversation(library, archiveId, conversationId) });
  }

  if (path.length === 3 && path[2] === "media") {
    const key = url.searchParams.get("key");
    const media = key === null ? null : findMedia(library, archiveId, key);
    return media ? serveMedia(request, media.file, key!) : notFound("Media file");
  }

  return notFound("Endpoint");
}

/** A file of the built app, or its index for any other path (the app has one page). */
function serveStatic(url: URL, staticDir: string): Response {
  const root = resolve(staticDir);
  let pathname: string;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    return new Response("Bad request", { status: 400 });
  }

  const file = resolve(root, `.${pathname}`);
  const inside = file === root || file.startsWith(root + sep);
  if (inside && existsSync(file) && statSync(file).isFile()) {
    return new Response(Bun.file(file), {
      headers: { "X-Content-Type-Options": "nosniff" },
    });
  }

  const index = resolve(root, "index.html");
  if (!existsSync(index)) return new Response("Not found", { status: 404 });
  return new Response(Bun.file(index), {
    headers: { "Cache-Control": "no-cache", "X-Content-Type-Options": "nosniff" },
  });
}

/**
 * Whether a request that changes the library comes from the ChatLens page itself. There
 * is no login, so this is what keeps another website, open in a browser on the same
 * network, from importing or removing archives behind the user's back:
 * - the app's own header, which a page of another origin can't send without the browser
 *   first asking this server for permission, which it never gives (no CORS headers);
 * - an Origin, when the browser sends one, that names this server.
 */
function isOwnRequest(request: Request, url: URL): boolean {
  if (request.headers.get(WRITE_HEADER) !== "1") return false;
  const origin = request.headers.get("Origin");
  if (origin === null) return true;
  try {
    return new URL(origin).host === (request.headers.get("Host") ?? url.host);
  } catch {
    return false;
  }
}

async function readBody(request: Request): Promise<Record<string, unknown> | null> {
  if (!(request.headers.get("Content-Type") ?? "").toLowerCase().startsWith("application/json")) {
    return null;
  }
  try {
    const body: unknown = await request.json();
    return body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * The routes that change the library: importing an export, removing an archive, storing
 * or removing a contact picture, and reading the findings folder again.
 */
async function handleWrite(
  request: Request,
  url: URL,
  library: Library,
  sources: SourceRoots,
  findingsDir: string | undefined,
): Promise<Response> {
  if (!isOwnRequest(request, url)) return json({ error: "This request didn't come from ChatLens." }, 403);
  const path = url.pathname.slice("/api/".length).split("/");

  // Reads the findings folder again now, without waiting for the server to look
  if (request.method === "POST" && path.length === 2 && path[0] === "findings" && path[1] === "scan") {
    try {
      return json(await scanFindings(library, findingsDir));
    } catch (error) {
      console.error("[server] Reading the findings folder failed:", error);
      return json({ error: "The findings couldn't be read. Nothing was changed." }, 500);
    }
  }

  if (path.length === 2 && path[0] === "avatars" && path[1] === "picture") {
    try {
      return await handleAvatarWrite(request, url, library);
    } catch (error) {
      console.error("[server] Storing a picture failed:", error);
      return json({ error: "The picture couldn't be stored." }, 500);
    }
  }

  try {
    if (request.method === "DELETE" && path.length === 2 && path[0] === "archives") {
      const archiveId = parseArchiveId(path[1]);
      return archiveId !== null && (await library.exclusive(() => removeArchive(library, archiveId)))
        ? json({ removed: path[1] })
        : notFound("Archive");
    }

    if (request.method === "POST" && path[0] === "imports" && path.length <= 2) {
      const preview = path[1] === "preview";
      if (path.length === 2 && !preview) return notFound("Endpoint");
      const body = await readBody(request);
      if (!body || typeof body.source !== "string" || typeof body.path !== "string") {
        return json({ error: "Expected JSON with a source and a path." }, 400);
      }
      if (preview) return json(await previewImport(library, sources, body.source, body.path));
      // An import is only ever the carrying out of a preview the user has seen
      if (typeof body.token !== "string" || body.token === "") {
        return json({ error: "An import needs the token of its preview." }, 400);
      }
      return json(
        await runImport(library, sources, body.source, body.path, {
          separate: body.separate === true,
          token: body.token,
        }),
      );
    }
  } catch (error) {
    if (error instanceof ImportError) return json({ error: error.message }, error.status);
    console.error("[server] Import failed:", error);
    return json({ error: "The import failed. Nothing was changed." }, 500);
  }

  return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, HEAD" } });
}

/**
 * Answers a request. Everything is a read, except importing an export (POST /api/imports),
 * removing an archive (DELETE /api/archives/:id), and storing or removing a contact
 * picture (PUT and DELETE /api/avatars/picture), and reading the findings folder again
 * (POST /api/findings/scan). POST /mcp is the MCP endpoint, which only reads, when it is
 * turned on.
 */
export function createHandler({
  library,
  staticDir,
  sources = {},
  allowedHosts = [],
  mcp,
  findingsDir,
}: ServerOptions) {
  return (request: Request): Response | Promise<Response> => {
    const url = new URL(request.url);
    if (!isKnownHost(request.headers.get("Host") ?? url.host, allowedHosts)) {
      return new Response(
        "ChatLens doesn't answer to this name. Use the server's address, or add the name to CHATLENS_ALLOWED_HOSTS.",
        { status: 403, headers: { "Content-Type": "text/plain; charset=utf-8" } },
      );
    }
    // It has a token of its own, and its own rules
    if (url.pathname === MCP_PATH) {
      return mcp
        ? mcp.handle(request)
        : json({ error: "The MCP endpoint is off. Set CHATLENS_MCP_TOKEN to turn it on." }, 404);
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      return url.pathname.startsWith("/api/")
        ? handleWrite(request, url, library, sources, findingsDir)
        : new Response("Method not allowed", { status: 405, headers: { Allow: "GET, HEAD" } });
    }

    try {
      if (url.pathname === "/api/library") {
        return json({ archives: describeArchives(library), sources: scanSources(sources) });
      }
      if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
        return handleApi(request, url, library);
      }
      if (staticDir) return serveStatic(url, staticDir);
      return new Response("ChatLens server: the app isn't built (no dist folder).", { status: 404 });
    } catch (error) {
      console.error("[server] Request failed:", url.pathname, error);
      return json({ error: "Internal error" }, 500);
    }
  };
}

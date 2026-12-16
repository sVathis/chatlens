import { existsSync, statSync } from "node:fs";
import { resolve, sep } from "node:path";
import {
  findMedia,
  listArchives,
  parseArchiveId,
  readArchive,
  readConversationJson,
  type Library,
} from "./library";

/** What `GET /api/health` answers, which is how the app tells a ChatLens server from any other. */
export const HEALTH = { app: "chatlens", api: 1 } as const;

export interface ServerOptions {
  library: Library;
  /** The built app (vite's `dist`), served for everything outside /api. Optional. */
  staticDir?: string;
}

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

function handleApi(request: Request, url: URL, library: Library): Response {
  const path = url.pathname.slice("/api/".length).split("/");

  if (path.length === 1 && path[0] === "health") return json(HEALTH);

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

/** Answers a request. The library is only read: every route is a GET. */
export function createHandler({ library, staticDir }: ServerOptions) {
  return (request: Request): Response => {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, HEAD" } });
    }

    const url = new URL(request.url);
    try {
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

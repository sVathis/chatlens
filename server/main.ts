import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { createHandler, MCP_PATH } from "./http";
import { openLibrary } from "./library";
import { MIN_TOKEN_LENGTH, openMcp } from "./mcp";
import { indexPending } from "./search";
import type { SourceRoots } from "./sources";

/**
 * The ChatLens server: the library's API and, when the app is built, the app itself.
 * Everything it needs comes from the environment:
 *
 *   CHATLENS_DATA    where the database and media are kept   (default ./data)
 *   CHATLENS_STATIC  the built app to serve                  (default ./dist, if it exists)
 *   CHATLENS_SOURCE_SKYPE, CHATLENS_SOURCE_VIBER, CHATLENS_SOURCE_GMAIL
 *                    the folders exports are imported from; they are only read
 *   CHATLENS_HOST    the address to listen on                (default 0.0.0.0: the whole LAN)
 *   CHATLENS_ALLOWED_HOSTS
 *                    names the server answers to, comma-separated, beyond its addresses,
 *                    localhost and this machine's name (say, a name your router gives it)
 *   CHATLENS_MCP_TOKEN
 *                    turns on the read-only MCP endpoint at /mcp, for assistants; every
 *                    request to it must carry this as a bearer token (32 characters or more)
 *   PORT             the port                                (default 4180)
 */
const dataDir = resolve(process.env.CHATLENS_DATA || "data");
const staticDir = resolve(process.env.CHATLENS_STATIC || "dist");
const port = Number(process.env.PORT || 4180);
const hostname = process.env.CHATLENS_HOST || "0.0.0.0";
// A kind with no folder given isn't offered for import
const folder = (value: string | undefined) => (value ? resolve(value) : undefined);
const sources: SourceRoots = {
  skype: folder(process.env.CHATLENS_SOURCE_SKYPE),
  viber: folder(process.env.CHATLENS_SOURCE_VIBER),
  gmail: folder(process.env.CHATLENS_SOURCE_GMAIL),
};

const mcpToken = process.env.CHATLENS_MCP_TOKEN ?? "";
if (mcpToken !== "" && mcpToken.length < MIN_TOKEN_LENGTH) {
  // Not left off quietly: whoever set it expects it to be on, and it isn't safe to be
  console.error(
    `CHATLENS_MCP_TOKEN is too short: it must be at least ${MIN_TOKEN_LENGTH} characters (try \`openssl rand -hex 32\`).`,
  );
  process.exit(1);
}

const library = openLibrary(dataDir);
const mcp = mcpToken === "" ? undefined : openMcp(library, mcpToken);
const server = Bun.serve({
  port,
  hostname,
  fetch: createHandler({
    library,
    staticDir: existsSync(staticDir) ? staticDir : undefined,
    sources,
    allowedHosts: (process.env.CHATLENS_ALLOWED_HOSTS ?? "").split(",").map((name) => name.trim()).filter(Boolean),
    mcp,
  }),
});

console.log(`ChatLens server on http://${server.hostname}:${server.port} (data: ${dataDir})`);
if (mcp) console.log(`MCP endpoint on ${MCP_PATH} (read-only, needs the token).`);
if (!existsSync(staticDir)) {
  console.log("No built app found: serving the API only. Run the dev server beside it.");
}

// Archives imported before the library had a search index get theirs now, while the
// server is already answering
indexPending(library).then(
  (indexed) => {
    if (indexed > 0) console.log(`Search index made for ${indexed} archive${indexed === 1 ? "" : "s"}.`);
  },
  (error) => console.error("[server] Making the search index failed:", error),
);

const stop = () => {
  server.stop();
  mcp?.close();
  library.close();
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);

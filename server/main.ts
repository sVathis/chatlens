import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { scanFindings, type FindingsScan } from "./findings";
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
 *   CHATLENS_FINDINGS
 *                    the folder analysis findings are read from (each run a folder with a
 *                    findings.json); it is only read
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

const findingsDir = folder(process.env.CHATLENS_FINDINGS);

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
    findingsDir,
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

// Findings are read from their folder now, and again every few minutes, so a new analysis
// shows up without a restart. Only what changed is said, and a folder that isn't there
// (a drive not mounted) changes nothing.
const FINDINGS_EVERY_MS = 5 * 60 * 1000;
let findingsSeen: boolean | undefined;
const sayFindings = (scan: FindingsScan) => {
  if (scan.available !== findingsSeen) {
    findingsSeen = scan.available;
    console.log(
      scan.available
        ? `Findings folder: ${findingsDir}`
        : `The findings folder isn't there or is empty (${findingsDir}): the findings already read are kept.`,
    );
  }
  const said = (count: number, what: string) => (count > 0 ? [`${count} run${count === 1 ? "" : "s"} ${what}`] : []);
  const changes = [...said(scan.imported.length, "read"), ...said(scan.removed.length, "removed")];
  if (changes.length > 0) console.log(`Findings: ${changes.join(", ")}.`);
  for (const { run, problem } of scan.problems) console.error(`[findings] ${run}: ${problem}`);
};
const readFindings = () =>
  scanFindings(library, findingsDir).then(sayFindings, (error) =>
    console.error("[server] Reading the findings folder failed:", error),
  );
let findingsTimer: ReturnType<typeof setInterval> | undefined;
if (findingsDir) {
  void readFindings();
  findingsTimer = setInterval(readFindings, FINDINGS_EVERY_MS);
}

const stop = () => {
  clearInterval(findingsTimer);
  server.stop();
  mcp?.close();
  library.close();
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);

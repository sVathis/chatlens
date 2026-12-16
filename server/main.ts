import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { createHandler } from "./http";
import { openLibrary } from "./library";

/**
 * The ChatLens server: the library's API and, when the app is built, the app itself.
 * Everything it needs comes from the environment:
 *
 *   CHATLENS_DATA    where the database and media are kept   (default ./data)
 *   CHATLENS_STATIC  the built app to serve                  (default ./dist, if it exists)
 *   CHATLENS_HOST    the address to listen on                (default 0.0.0.0: the whole LAN)
 *   PORT             the port                                (default 4180)
 */
const dataDir = resolve(process.env.CHATLENS_DATA || "data");
const staticDir = resolve(process.env.CHATLENS_STATIC || "dist");
const port = Number(process.env.PORT || 4180);
const hostname = process.env.CHATLENS_HOST || "0.0.0.0";

const library = openLibrary(dataDir);
const server = Bun.serve({
  port,
  hostname,
  fetch: createHandler({ library, staticDir: existsSync(staticDir) ? staticDir : undefined }),
});

console.log(`ChatLens server on http://${server.hostname}:${server.port} (data: ${dataDir})`);
if (!existsSync(staticDir)) {
  console.log("No built app found: serving the API only. Run the dev server beside it.");
}

const stop = () => {
  server.stop();
  library.close();
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);

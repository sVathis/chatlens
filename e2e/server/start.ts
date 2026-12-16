import { rmSync } from "node:fs";
import viberSample from "../../src/__tests__/fixtures/viberSample.json";
import { viberSource } from "../../src/sources/viber";
import type { ViberExport } from "../../src/sources/viber/types";
import { createHandler } from "../../server/http";
import { openLibrary } from "../../server/library";
import {
  TINY_PNG,
  skypeExport,
  store,
  tempDir,
  writeSourceFiles,
} from "../../server/testing/synthetic";

/**
 * The server the browser tests' library comes from: a ChatLens server over a temporary
 * data folder holding two synthetic archives (the same made-up exports the other tests
 * upload). Started by playwright.config.ts; run with Bun.
 */
const VIBER_PHOTO ="media/Alice Example/2023-11-14_104_photo1.png";

const dataDir = tempDir("e2e-data");
const sourceDir = tempDir("e2e-source");
const library = openLibrary(dataDir);

store(library, skypeExport(400), "Skype · synthetic");

const viber = structuredClone(viberSample) as unknown as ViberExport;
const photo = viber.chats[0].messages.find((m) => m.id === 104);
if (!photo?.media) throw new Error("The Viber sample no longer has its photo message");
photo.media.path = VIBER_PHOTO;
// Stored last, so it is the one the library opens first
store(
  library,
  viberSource.fromJson(viber),
  "Viber · synthetic",
  writeSourceFiles(sourceDir, { [VIBER_PHOTO]: TINY_PNG }),
);

const server = Bun.serve({
  port: Number(process.env.PORT),
  hostname: "127.0.0.1",
  fetch: createHandler({ library }),
});
console.log(`Synthetic ChatLens library on http://127.0.0.1:${server.port}`);

const stop = () => {
  server.stop(true);
  library.close();
  rmSync(dataDir, { recursive: true, force: true });
  rmSync(sourceDir, { recursive: true, force: true });
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);

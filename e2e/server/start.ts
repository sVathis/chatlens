import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createSyntheticExport } from "../../src/__tests__/fixtures/syntheticExport";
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
 * data folder. Started by playwright.config.ts; run with Bun. Everything in it is made up:
 * the same synthetic exports the other tests upload.
 *
 * - By default it holds two archives, and has no source folders: the tests that read.
 * - With CHATLENS_E2E_IMPORT=1 it starts empty and has source folders with exports to
 *   import: one Skype export for each browser the tests run in (they share this server,
 *   so each imports and removes its own), and a Viber export.
 */
const VIBER_PHOTO = "media/Alice Example/2023-11-14_104_photo1.png";

const dataDir = tempDir("e2e-data");
const sourceDir = tempDir("e2e-source");
const library = openLibrary(dataDir);
const importing = process.env.CHATLENS_E2E_IMPORT === "1";

const viber = structuredClone(viberSample) as unknown as ViberExport;
const photo = viber.chats[0].messages.find((m) => m.id === 104);
if (!photo?.media) throw new Error("The Viber sample no longer has its photo message");
photo.media.path = VIBER_PHOTO;

const sources = {
  skype: join(sourceDir, "skype"),
  viber: join(sourceDir, "viber"),
  gmail: join(sourceDir, "gmail"),
};

if (importing) {
  for (const folder of Object.values(sources)) mkdirSync(folder, { recursive: true });
  // Different export dates, so each is an export of its own
  const browsers = { chromium: "2021-01-01", firefox: "2022-02-02" };
  for (const [browser, date] of Object.entries(browsers)) {
    const { exportData } = createSyntheticExport(120);
    exportData.exportDate = `${date}T00:00:00.000Z`;
    mkdirSync(join(sources.skype, browser));
    writeFileSync(join(sources.skype, browser, "messages.json"), JSON.stringify(exportData));
  }
  mkdirSync(join(sources.viber, "phone"));
  writeFileSync(join(sources.viber, "phone", "viber_export.json"), JSON.stringify(viber));
  writeSourceFiles(join(sources.viber, "phone"), { [VIBER_PHOTO]: TINY_PNG });
} else {
  await store(library, skypeExport(400), "Skype · synthetic");
  // Stored last, so it is the one the library opens first
  await store(
    library,
    viberSource.fromJson(viber),
    "Viber · synthetic",
    writeSourceFiles(sourceDir, { [VIBER_PHOTO]: TINY_PNG }),
  );
}

const server = Bun.serve({
  port: Number(process.env.PORT),
  hostname: "127.0.0.1",
  fetch: createHandler({ library, sources: importing ? sources : {} }),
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

import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createSyntheticExport } from "../../src/__tests__/fixtures/syntheticExport";
import viberSample from "../../src/__tests__/fixtures/viberSample.json";
import type { ChatExport } from "../../src/model/chat";
import { getSource } from "../../src/sources";
import { viberSource } from "../../src/sources/viber";
import type { ArchiveSummary } from "../../src/storage/types";
import { storeArchive, type Library, type MediaToStore } from "../library";

/**
 * Synthetic archives for the server's tests and the browser tests' server: the same
 * made-up exports the viewer's own tests use. Nothing here is real chat data.
 */

export const SKYPE_MEDIA_ID = "0-synthetic-media-1";
/** A 1x1 PNG. */
export const TINY_PNG = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  ),
  (c) => c.charCodeAt(0),
);

export function tempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), `chatlens-${prefix}-`));
}

/** Writes files into a folder standing in for an export's own (a read-only mount). */
export function writeSourceFiles(dir: string, files: Record<string, Uint8Array | string>): MediaToStore[] {
  return Object.entries(files).map(([key, contents]) => {
    const file = join(dir, key);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, contents);
    return { key, file };
  });
}

export function store(
  library: Library,
  data: ChatExport,
  label: string,
  media: MediaToStore[] = [],
): Promise<ArchiveSummary> {
  const source = getSource(data.source);
  return storeArchive(library, {
    data,
    label,
    media,
    preview: (conversation) => source.preview(conversation.messages, data.ownerId),
  });
}

export const skypeExport = (count = 300): ChatExport => createSyntheticExport(count).chatExport;
export const viberExport = (): ChatExport => viberSource.fromJson(structuredClone(viberSample));

/** Skype's files for one picture: its metadata and the picture itself. */
export const skypeMediaFiles = (): Record<string, Uint8Array | string> => ({
  [`${SKYPE_MEDIA_ID}.json`]: JSON.stringify({ filename: "synthetic.png", expiry_date: "", contents: {} }),
  [`${SKYPE_MEDIA_ID}.1.png`]: TINY_PNG,
});

/**
 * Takes a library's schema back to before it had a search index (schema 4), for tests of
 * what an older library gains when it is opened. Follow it with the PRAGMA user_version
 * the test is about.
 */
export const BEFORE_SEARCH_INDEX =
  "DROP TABLE findings; DROP TABLE finding_runs; DROP TABLE message_index_records; DROP TABLE message_index; DROP TABLE message_fts; ALTER TABLE archives DROP COLUMN index_version;";

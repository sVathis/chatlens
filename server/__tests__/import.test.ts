import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { CONVERSATION_ID, OWNER_ID, createSyntheticExport } from "../../src/__tests__/fixtures/syntheticExport";
import viberSample from "../../src/__tests__/fixtures/viberSample.json";
import type { ViberExport, ViberMessage, ViberMsg } from "../../src/sources/viber/types";
import type { ImportPreview, ImportResult, LibraryOverview } from "../../src/storage/types";
import { createHandler, WRITE_HEADER } from "../http";
import { ImportError, previewImport, runImport } from "../importer";
import {
  describeArchives,
  findMedia,
  listArchives,
  openLibrary,
  readArchive,
  readConversationJson,
  removeArchive,
  type Library,
} from "../library";
import { scanSources, type SourceRoots } from "../sources";
import { TINY_PNG, tempDir } from "../testing/synthetic";

// Importing from the source folders into a temporary library. Every export here is made
// up: the viewer's synthetic Skype export and the Viber exporter's own sample.

let dataDir: string;
let sourceDir: string;
let library: Library;
let roots: SourceRoots;

beforeEach(() => {
  dataDir = tempDir("import-data");
  sourceDir = tempDir("import-source");
  for (const kind of ["skype", "viber", "gmail"]) mkdirSync(join(sourceDir, kind));
  roots = {
    skype: join(sourceDir, "skype"),
    viber: join(sourceDir, "viber"),
    gmail: join(sourceDir, "gmail"),
  };
  library = openLibrary(dataDir);
});
afterEach(() => {
  library.close();
  rmSync(dataDir, { recursive: true, force: true });
  rmSync(sourceDir, { recursive: true, force: true });
});

function write(file: string, contents: string | Uint8Array) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, contents);
}

/** Every file under a folder with its size, time and bytes: what "untouched" means. */
function snapshot(dir: string): Record<string, string> {
  const seen: Record<string, string> = {};
  const walk = (folder: string) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile()) {
        const stat = statSync(path);
        seen[relative(dir, path)] = `${stat.size}:${stat.mtimeMs}:${readFileSync(path).toString("base64")}`;
      }
    }
  };
  walk(dir);
  return seen;
}

/** Everything the library holds, to tell whether anything changed. */
function libraryState() {
  const count = (table: string) =>
    (library.db.query(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;
  return {
    archives: library.db.query("SELECT id, label, state, updated_at FROM archives ORDER BY id").all(),
    conversations: count("conversations"),
    messages: library.db.query("SELECT archive_id, conversation_id, id, position, body_json, missing_since_import FROM messages ORDER BY 1, 2, 4").all(),
    people: count("people"),
    media: library.db.query("SELECT archive_id, key, path, size FROM media ORDER BY 1, 2").all(),
    imports: count("imports"),
    files: snapshot(join(dataDir, "media")),
  };
}

// --- Skype exports ---------------------------------------------------------------------

function writeSkype(
  name: string,
  options: { count?: number; exportDate?: string; media?: Record<string, string | Uint8Array> } = {},
) {
  const { exportData } = createSyntheticExport(options.count ?? 60);
  if (options.exportDate) exportData.exportDate = options.exportDate;
  const dir = join(roots.skype!, name);
  write(join(dir, "messages.json"), JSON.stringify(exportData));
  for (const [file, contents] of Object.entries(options.media ?? {})) write(join(dir, "media", file), contents);
  return exportData;
}

// --- Viber exports ---------------------------------------------------------------------

const DIRECT = "viber:10";
const PHOTO = "media/Alice Example/2023-11-14_104_photo1.jpg";
const CLIP_THUMB = "media/Alice Example/thumb_2023-11-14_105_clip.jpg";
const CLIP = "media/Alice Example/2023-11-14_105_clip.mp4";
const STICKER = "media/stickers/00040103.png";

const viberData = () => structuredClone(viberSample) as unknown as ViberExport;
const directChat = (data: ViberExport) => data.chats.find((chat) => chat.id === 10)!;
const messageOf = (data: ViberExport, id: number) => directChat(data).messages.find((m) => m.id === id)!;

function writeViber(name: string, data: ViberExport, media: Record<string, string | Uint8Array> = {}) {
  const dir = join(roots.viber!, name);
  write(join(dir, "viber_export.json"), JSON.stringify(data));
  for (const [path, contents] of Object.entries(media)) write(join(dir, path), contents);
}

const viberMedia = () => ({ [PHOTO]: "photo-bytes", [CLIP_THUMB]: "thumb", [STICKER]: TINY_PNG });

/** The stored messages of a conversation, newest first, with what the database notes on each. */
function stored(archiveId: string, conversationId: string) {
  return (
    library.db
      .query(
        "SELECT id, body_json, missing_since_import FROM messages WHERE archive_id = ? AND conversation_id = ? ORDER BY position",
      )
      .all(Number(archiveId), conversationId) as { id: string; body_json: string; missing_since_import: number | null }[]
  ).map((row) => ({ id: row.id, body: JSON.parse(row.body_json) as ViberMsg, missingSince: row.missing_since_import }));
}

const mediaBytes = (archiveId: string, key: string) =>
  readFileSync(findMedia(library, Number(archiveId), key)!.file, "utf8");

const run = (source: string, path: string, options?: { separate?: boolean }) =>
  runImport(library, roots, source, path, options);
const preview = (source: string, path: string) => previewImport(library, roots, source, path);

describe("the source folders", () => {
  it("lists the exports in each, the source folder itself or folders inside it", () => {
    writeSkype("2024-12-31");
    writeSkype("older/2023");
    writeViber("phone", viberData());
    write(join(roots.gmail!, "All mail.mbox"), "From synthetic");
    write(join(roots.skype!, "notes.txt"), "not an export");

    const [skype, viber, gmail] = scanSources(roots);

    expect(skype).toMatchObject({ source: "skype", configured: true, available: true, supported: true });
    expect(skype.exports.map((e) => e.path)).toEqual(["2024-12-31", "older/2023"]);
    expect(skype.exports[0].sizeBytes).toBeGreaterThan(0);
    expect(viber.exports.map((e) => e.path)).toEqual(["phone"]);
    // Kept for later: the folder is there, but nothing in it is read
    expect(gmail).toMatchObject({ source: "gmail", configured: true, supported: false, exports: [] });
  });

  it("finds an export that is the source folder itself", () => {
    write(join(roots.viber!, "viber_export.json"), JSON.stringify(viberData()));
    expect(scanSources(roots)[1].exports.map((e) => e.path)).toEqual([""]);
  });

  it("says which kinds have no folder, or one that isn't there", () => {
    const [skype, viber, gmail] = scanSources({ skype: join(sourceDir, "nowhere") });
    expect(skype).toMatchObject({ configured: true, available: false, exports: [] });
    expect(viber).toMatchObject({ configured: false, available: false, exports: [] });
    expect(gmail).toMatchObject({ configured: false, exports: [] });
  });

  it("doesn't follow a link out of a source folder, or look inside an export for more", () => {
    const outside = tempDir("outside");
    try {
      write(join(outside, "messages.json"), "{}");
      symlinkSync(outside, join(roots.skype!, "linked"));
      writeSkype("real");
      // A folder inside an export that happens to hold the same file name
      write(join(roots.skype!, "real", "media", "messages.json"), "{}");

      expect(scanSources(roots)[0].exports.map((e) => e.path)).toEqual(["real"]);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("imports only what a scan finds: a path can't name anything else", async () => {
    writeSkype("real");
    const outside = join(sourceDir, "elsewhere");
    write(join(outside, "messages.json"), JSON.stringify(createSyntheticExport(5).exportData));

    for (const path of ["../elsewhere", "real/..", "/etc", "real/../../elsewhere", join(sourceDir, "elsewhere")]) {
      await expect(run("skype", path)).rejects.toThrow(/no such export/);
      await expect(preview("skype", path)).rejects.toThrow(/no such export/);
    }
    await expect(run("gmail", "")).rejects.toThrow(/no such export/);
    await expect(run("anything", "real")).rejects.toThrow(/no such export/);
    expect(listArchives(library)).toEqual([]);
  });
});

describe("importing a Skype export", () => {
  it("stores it as an archive, with its media and a line in the import log", async () => {
    const exportData = writeSkype("2024", {
      media: { "0-abc.json": JSON.stringify({ filename: "a.png" }), "0-abc.1.png": TINY_PNG },
    });

    expect(await preview("skype", "2024")).toMatchObject({
      action: "new",
      source: "skype",
      conversations: 3,
      mediaFiles: 2,
      exportedAt: exportData.exportDate,
    });
    expect(listArchives(library)).toEqual([]);

    const result = await run("skype", "2024");

    expect(result.action).toBe("new");
    expect(result.archive).toMatchObject({ source: "skype", ownerId: OWNER_ID });
    expect(result.archive.label).toBe("Skype · live:.cid.synthetic-owner · 2024-12-31");
    const read = readArchive(library, Number(result.archive.id))!;
    expect(read.mediaKeys).toEqual(["0-abc.1.png", "0-abc.json"]);
    const messages = JSON.parse(readConversationJson(library, Number(result.archive.id), CONVERSATION_ID)!).messages;
    // The IDs links point at, in the viewer's order
    expect(messages.map((m: { id: string }) => m.id)).toEqual(
      [...exportData.conversations.find((c) => c.id === CONVERSATION_ID)!.MessageList].map((m) => m.id),
    );

    const [details] = describeArchives(library);
    expect(details).toMatchObject({ conversations: 3, mediaFiles: 2 });
    expect(details.imports).toHaveLength(1);
    expect(details.imports[0]).toMatchObject({
      sourcePath: "2024",
      exportStamp: exportData.exportDate,
      added: details.messages,
      updated: 0,
      unchanged: 0,
      keptMissing: 0,
    });
  });

  it("recognises the same export the second time, and changes nothing", async () => {
    writeSkype("2024", { media: { "0-abc.1.png": TINY_PNG } });
    const first = await run("skype", "2024");
    const before = libraryState();

    expect(await preview("skype", "2024")).toMatchObject({ action: "already-imported", archiveId: first.archive.id });
    const second = await run("skype", "2024");

    expect(second).toMatchObject({ action: "already-imported", archive: { id: first.archive.id } });
    expect(libraryState()).toEqual(before);
  });

  it("recognises it in another folder too: it is the export that counts, not where it is", async () => {
    writeSkype("2024");
    writeSkype("copy-of-2024");
    const first = await run("skype", "2024");

    expect(await run("skype", "copy-of-2024")).toMatchObject({ action: "already-imported", archive: { id: first.archive.id } });
    expect(listArchives(library)).toHaveLength(1);
  });

  it("keeps a later export of the same account as an archive of its own", async () => {
    writeSkype("2024", { exportDate: "2024-12-31T00:00:00.000Z" });
    writeSkype("2025", { exportDate: "2025-06-30T00:00:00.000Z", count: 80 });
    const first = await run("skype", "2024");
    const second = await run("skype", "2025");

    expect(second.action).toBe("new");
    expect(second.archive.id).not.toBe(first.archive.id);
    expect(listArchives(library)).toHaveLength(2);
  });

  it("says so when the file isn't a Skype export", async () => {
    write(join(roots.skype!, "broken", "messages.json"), "this is not JSON");
    write(join(roots.skype!, "other", "messages.json"), JSON.stringify({ something: "else" }));

    await expect(run("skype", "broken")).rejects.toThrow(/couldn't be read as JSON/);
    await expect(run("skype", "other")).rejects.toThrow(/not a Skype export/);
    expect(listArchives(library)).toEqual([]);
  });
});

describe("importing a Viber export", () => {
  it("stores the first export of an account as a new archive", async () => {
    writeViber("first", viberData(), viberMedia());

    expect(await preview("viber", "first")).toMatchObject({ action: "new", mediaFiles: 3 });
    const result = await run("viber", "first");

    expect(result).toMatchObject({ action: "new", archive: { source: "viber", label: "Viber · Me Synthetic" } });
    expect(readArchive(library, Number(result.archive.id))!.mediaKeys).toEqual([PHOTO, STICKER, CLIP_THUMB].sort());
    expect(mediaBytes(result.archive.id, PHOTO)).toBe("photo-bytes");
  });

  it("adds a later export's new messages to the same archive", async () => {
    const older = viberData();
    directChat(older).messages = directChat(older).messages.filter((m) => m.id <= 104);
    writeViber("first", older, viberMedia());
    writeViber("second", viberData(), viberMedia());
    const first = await run("viber", "first");
    const olderCount = older.chats.reduce((n, c) => n + c.messages.length, 0);
    const fullCount = viberData().chats.reduce((n, c) => n + c.messages.length, 0);

    const plan = await preview("viber", "second");
    expect(plan).toMatchObject({
      action: "merge",
      archiveId: first.archive.id,
      counts: { added: fullCount - olderCount, updated: 0, unchanged: olderCount, keptMissing: 0 },
    });
    // Looking changed nothing
    expect(describeArchives(library)[0].messages).toBe(olderCount);

    const result = await run("viber", "second");

    expect(result).toMatchObject({ action: "merge", archive: { id: first.archive.id }, counts: plan.counts });
    expect(listArchives(library)).toHaveLength(1);
    // As a fresh import of the newer export would have it: same messages, same order
    const expected = [...directChat(viberData()).messages].reverse().map((m) => String(m.id));
    expect(stored(first.archive.id, DIRECT).map((m) => m.id)).toEqual(expected);
    expect(stored(first.archive.id, DIRECT).every((m) => m.missingSince === null)).toBe(true);
    const [details] = describeArchives(library);
    expect(details.messages).toBe(fullCount);
    expect(details.imports.map((i) => i.sourcePath)).toEqual(["second", "first"]);
    expect(details.imports[0]).toMatchObject(plan.counts!);
    // The list's count and line follow the merged conversation
    const summary = readArchive(library, Number(first.archive.id))!.conversations.find((c) => c.id === DIRECT)!;
    expect(summary.messageCount).toBe(expected.length);
  });

  it("importing the same export again finds everything unchanged", async () => {
    writeViber("first", viberData(), viberMedia());
    await run("viber", "first");
    const total = viberData().chats.reduce((n, c) => n + c.messages.length, 0);
    const before = libraryState();

    const again = await run("viber", "first");

    expect(again.counts).toEqual({ added: 0, updated: 0, unchanged: total, keptMissing: 0 });
    const after = libraryState();
    expect(after.messages).toEqual(before.messages);
    expect(after.media).toEqual(before.media);
    expect(after.files).toEqual(before.files);
    expect(after.imports).toBe(before.imports + 1);
  });

  it("takes an edited message from the newer export", async () => {
    writeViber("first", viberData());
    const newer = viberData();
    Object.assign(messageOf(newer, 101), { text: "Hello there, edited", edited: true });
    writeViber("second", newer);
    const { archive } = await run("viber", "first");

    const result = await run("viber", "second");

    expect(result.counts).toMatchObject({ added: 0, updated: 1, keptMissing: 0 });
    const message = stored(archive.id, DIRECT).find((m) => m.id === "101")!;
    expect(message.body).toMatchObject({ text: "Hello there, edited", edited: true });
    expect(message.missingSince).toBeNull();
  });

  it("takes names, numbers and chat titles from the newer export", async () => {
    writeViber("first", viberData());
    const newer = viberData();
    newer.contacts!["2"].name = "Alice Renamed";
    directChat(newer).title = "Alice Renamed";
    writeViber("second", newer);
    const { archive } = await run("viber", "first");

    await run("viber", "second");

    const read = readArchive(library, Number(archive.id))!;
    expect(read.people["viber:2"].name).toBe("Alice Renamed");
    expect(read.conversations.find((c) => c.id === DIRECT)!.title).toBe("Alice Renamed");
  });

  it("keeps a message the newer export no longer has, where it was, and notes it", async () => {
    writeViber("first", viberData(), viberMedia());
    const newer = viberData();
    // 102 is gone, and so is the newest message of the chat
    const all = directChat(newer).messages;
    const newest = all[all.length - 1];
    directChat(newer).messages = all.filter((m) => m.id !== 102 && m.id !== newest.id);
    writeViber("second", newer, viberMedia());
    const { archive } = await run("viber", "first");
    const before = stored(archive.id, DIRECT);

    const plan = await preview("viber", "second");
    expect(plan.counts).toMatchObject({ added: 0, keptMissing: 2 });
    await run("viber", "second");

    const after = stored(archive.id, DIRECT);
    // Not one message lost, and none out of place
    expect(after.map((m) => m.id)).toEqual(before.map((m) => m.id));
    const secondImport = describeArchives(library)[0].imports[0].id;
    const missing = after.filter((m) => m.missingSince !== null);
    expect(missing.map((m) => m.id).sort()).toEqual(["102", String(newest.id)].sort());
    expect(missing.every((m) => m.missingSince === secondImport)).toBe(true);
    expect(after.find((m) => m.id === "102")!.body).toEqual(before.find((m) => m.id === "102")!.body);
    // The chat is still dated by its newest message, though only the archive has it
    const summary = readArchive(library, Number(archive.id))!.conversations.find((c) => c.id === DIRECT)!;
    expect(new Date(summary.lastActivity).getTime()).toBe(newest.timestamp);
    expect(summary.messageCount).toBe(before.length);
    // What the viewer reads is unchanged by the note
    const read = JSON.parse(readConversationJson(library, Number(archive.id), DIRECT)!);
    expect(read.messages.map((m: { id: string }) => m.id)).toEqual(before.map((m) => m.id));
  });

  it("remembers when a message was first found missing, and forgets if it comes back", async () => {
    writeViber("first", viberData());
    const without = viberData();
    directChat(without).messages = directChat(without).messages.filter((m) => m.id !== 102);
    writeViber("second", without);
    writeViber("third", without);
    writeViber("fourth", viberData());
    const { archive } = await run("viber", "first");
    const noteOn102 = () => stored(archive.id, DIRECT).find((m) => m.id === "102")!.missingSince;

    await run("viber", "second");
    const firstFound = noteOn102();
    expect(firstFound).not.toBeNull();
    await run("viber", "third");
    expect(noteOn102()).toBe(firstFound);

    await run("viber", "fourth");
    expect(noteOn102()).toBeNull();
  });

  it("keeps a whole chat the newer export no longer has", async () => {
    writeViber("first", viberData());
    const newer = viberData();
    const dropped = newer.chats.find((chat) => chat.id === 20)!;
    newer.chats = newer.chats.filter((chat) => chat.id !== 20);
    writeViber("second", newer);
    const { archive } = await run("viber", "first");

    const result = await run("viber", "second");

    expect(result.counts!.keptMissing).toBe(dropped.messages.length);
    const kept = stored(archive.id, "viber:20");
    expect(kept).toHaveLength(dropped.messages.length);
    expect(kept.every((m) => m.missingSince !== null)).toBe(true);
    expect(readArchive(library, Number(archive.id))!.conversations.some((c) => c.id === "viber:20")).toBe(true);
  });

  it("keeps a quote pointing at a message only the archive has", async () => {
    writeViber("first", viberData());
    const newer = viberData();
    // 102 quotes 101; the newer export lost 101, so it can't say what 102 quotes
    directChat(newer).messages = directChat(newer).messages.filter((m) => m.id !== 101);
    writeViber("second", newer);
    const { archive } = await run("viber", "first");

    await run("viber", "second");

    const reply = stored(archive.id, DIRECT).find((m) => m.id === "102")!.body;
    expect(reply.replyTo).toMatchObject({ messageId: "101" });
  });

  it("takes an original file in place of the thumbnail the archive had", async () => {
    writeViber("first", viberData(), viberMedia());
    const newer = viberData();
    messageOf(newer, 105).media = { path: CLIP, status: "original", name: "clip.mp4", durationMs: 22431 };
    writeViber("second", newer, { ...viberMedia(), [CLIP]: "the-whole-video" });
    const { archive } = await run("viber", "first");

    const result = await run("viber", "second");

    expect(result.counts).toMatchObject({ updated: 1 });
    const clip = stored(archive.id, DIRECT).find((m) => m.id === "105")!.body;
    expect(clip.media).toMatchObject({ path: CLIP, status: "original" });
    expect(mediaBytes(archive.id, CLIP)).toBe("the-whole-video");
  });

  it("never gives up an original for a thumbnail", async () => {
    writeViber("first", viberData(), viberMedia());
    const newer = viberData();
    const THUMB = "media/Alice Example/thumb_2023-11-14_104_photo1.jpg";
    messageOf(newer, 104).media = { path: THUMB, status: "thumbnail", name: "photo1.jpg" };
    // The newer export even has a smaller file under the original's name
    writeViber("second", newer, { [THUMB]: "t", [PHOTO]: "x", [CLIP_THUMB]: "thumb", [STICKER]: TINY_PNG });
    const { archive } = await run("viber", "first");

    await run("viber", "second");

    const photo = stored(archive.id, DIRECT).find((m) => m.id === "104")!.body;
    expect(photo.media).toMatchObject({ path: PHOTO, status: "original" });
    expect(mediaBytes(archive.id, PHOTO)).toBe("photo-bytes");
    // The caption and the rest still follow the newer export
    expect(photo.caption).toBe("Look at this");
  });

  it("keeps the media of a message the newer export no longer has", async () => {
    writeViber("first", viberData(), viberMedia());
    const newer = viberData();
    directChat(newer).messages = directChat(newer).messages.filter((m) => m.id !== 104);
    // Its file is gone from the newer export too, and another sits under its name
    writeViber("second", newer, { [PHOTO]: "something else entirely", [CLIP_THUMB]: "thumb", [STICKER]: TINY_PNG });
    const { archive } = await run("viber", "first");

    await run("viber", "second");

    expect(stored(archive.id, DIRECT).find((m) => m.id === "104")!.body.media?.path).toBe(PHOTO);
    expect(mediaBytes(archive.id, PHOTO)).toBe("photo-bytes");
  });

  it("takes a file that changed under the same name, and lets the old one go", async () => {
    writeViber("first", viberData(), viberMedia());
    writeViber("second", viberData(), { ...viberMedia(), [CLIP_THUMB]: "a sharper thumbnail" });
    const { archive } = await run("viber", "first");
    const oldFile = findMedia(library, Number(archive.id), CLIP_THUMB)!.file;

    await run("viber", "second");

    expect(mediaBytes(archive.id, CLIP_THUMB)).toBe("a sharper thumbnail");
    expect(existsSync(oldFile)).toBe(false);
    // Nothing is left in the folder that no row points at
    const rows = (library.db.query("SELECT path FROM media WHERE archive_id = ?").all(Number(archive.id)) as { path: string }[]).map(
      (row) => row.path.split("/")[1],
    );
    expect(readdirSync(join(dataDir, "media", archive.id)).sort()).toEqual(rows.sort());
  });

  it("refuses to merge an export whose IDs name other messages, and can store it apart", async () => {
    writeViber("first", viberData(), viberMedia());
    // The same account after its database was rebuilt: the same IDs, other messages
    const rebuilt = viberData();
    for (const chat of rebuilt.chats) {
      chat.messages = chat.messages.map(
        (message, index): ViberMessage => ({ ...message, timestamp: 1800000000000 + index * 60000, text: `renumbered ${index}` }),
      );
    }
    writeViber("rebuilt", rebuilt);
    const original = await run("viber", "first");
    const before = libraryState();

    const plan = await preview("viber", "rebuilt");
    expect(plan.action).toBe("refused");
    expect(plan.archiveId).toBe(original.archive.id);
    expect(plan.refusal!.mismatched).toBe(plan.refusal!.overlapping);
    expect(plan.refusal!.overlapping).toBeGreaterThan(0);

    const refused = run("viber", "rebuilt");
    await expect(refused).rejects.toThrow(/doesn't match the archive/);
    await refused.catch((error) => expect((error as ImportError).status).toBe(409));
    expect(libraryState()).toEqual(before);

    const apart = await run("viber", "rebuilt", { separate: true });
    expect(apart.action).toBe("new");
    expect(apart.archive.id).not.toBe(original.archive.id);
    expect(stored(original.archive.id, DIRECT).map((m) => m.body.text)).not.toContain("renumbered 0");
    expect(stored(apart.archive.id, DIRECT).some((m) => m.body.text === "renumbered 0")).toBe(true);

    // The account's own archive is still the one a matching export goes into
    const later = await run("viber", "first");
    expect(later).toMatchObject({ action: "merge", archive: { id: original.archive.id } });
    expect(listArchives(library)).toHaveLength(2);
  });

  it("lets a few messages disagree by a few seconds, as clocks do", async () => {
    writeViber("first", viberData());
    const newer = viberData();
    for (const chat of newer.chats) for (const message of chat.messages) message.timestamp += 2000;
    writeViber("second", newer);
    await run("viber", "first");

    expect((await preview("viber", "second")).action).toBe("merge");
  });

  it("never merges an export that doesn't say whose it is", async () => {
    const nameless = viberData();
    delete nameless.self!.number;
    writeViber("first", nameless);
    writeViber("second", nameless);

    expect((await preview("viber", "first")).action).toBe("new");
    const first = await run("viber", "first");
    // Even the very same export: nothing says it is the same account's
    expect((await preview("viber", "second")).action).toBe("new");
    const second = await run("viber", "second");

    expect(second.action).toBe("new");
    expect(second.archive.id).not.toBe(first.archive.id);
    expect(listArchives(library)).toHaveLength(2);
  });

  it("keeps two accounts apart by their numbers", async () => {
    writeViber("mine", viberData());
    const other = viberData();
    other.self!.number = "+1 (000) 000-0099";
    writeViber("theirs", other);
    const mine = await run("viber", "mine");

    const theirs = await run("viber", "theirs");

    expect(theirs.action).toBe("new");
    expect(theirs.archive.id).not.toBe(mine.archive.id);
    // The same number written another way is the same account
    const spaced = viberData();
    spaced.self!.number = "+1 000 000 0001";
    writeViber("mine-again", spaced);
    expect(await run("viber", "mine-again")).toMatchObject({ action: "merge", archive: { id: mine.archive.id } });
  });

  it("says so when the file isn't a Viber export, or is from a newer exporter", async () => {
    write(join(roots.viber!, "other", "viber_export.json"), JSON.stringify({ chats: [] }));
    writeViber("future", { ...viberData(), version: 99 });

    await expect(run("viber", "other")).rejects.toThrow(/not a ViberPC-Export file/);
    await expect(run("viber", "future")).rejects.toThrow(/Unsupported Viber export version/);
    expect(listArchives(library)).toEqual([]);
  });
});

describe("an import that fails", () => {
  it("leaves the library as it was when a new archive can't be stored", async () => {
    writeSkype("good", { media: { "0-abc.1.png": TINY_PNG } });
    await run("skype", "good");
    // An export that names the same message twice can't be stored
    const { exportData } = createSyntheticExport(20);
    exportData.exportDate = "2025-01-01T00:00:00.000Z";
    const list = exportData.conversations[1].MessageList;
    list.push({ ...list[0] });
    write(join(roots.skype!, "broken", "messages.json"), JSON.stringify(exportData));
    write(join(roots.skype!, "broken", "media", "0-def.1.png"), TINY_PNG);
    const before = libraryState();

    await expect(run("skype", "broken")).rejects.toThrow();

    expect(libraryState()).toEqual(before);
    expect(readdirSync(join(dataDir, "media"))).toHaveLength(1);
    // And the next import works
    expect((await run("skype", "good")).action).toBe("already-imported");
  });

  it("leaves the archive as it was when a merge can't be written", async () => {
    writeViber("first", viberData(), viberMedia());
    const { archive } = await run("viber", "first");
    const broken = viberData();
    directChat(broken).messages.push({ ...messageOf(broken, 101) });
    Object.assign(messageOf(broken, 103), { text: "an edit that must not arrive" });
    writeViber("broken", broken, { ...viberMedia(), [CLIP]: "a new file that must not stay" });
    const before = libraryState();

    await expect(run("viber", "broken")).rejects.toThrow();

    expect(libraryState()).toEqual(before);
    expect(findMedia(library, Number(archive.id), CLIP)).toBeNull();
    expect((await run("viber", "first")).action).toBe("merge");
  });

  it("clears away an archive the server didn't live to finish importing", async () => {
    writeSkype("good");
    const { archive } = await run("skype", "good");
    // As a crash in the middle of copying media would leave things
    const { id } = library.db
      .query(
        `INSERT INTO archives (source, owner_id, label, exported_at, created_at, updated_at, state)
         VALUES ('skype', 'x', 'Half', '', '', '', 'importing') RETURNING id`,
      )
      .get() as { id: number };
    write(join(dataDir, "media", String(id), "000000.png"), TINY_PNG);
    expect(listArchives(library).map((a) => a.id)).toEqual([archive.id]);
    library.close();

    library = openLibrary(dataDir);

    expect(library.db.query("SELECT id FROM archives").all()).toEqual([{ id: Number(archive.id) }]);
    expect(existsSync(join(dataDir, "media", String(id)))).toBe(false);
  });
});

describe("the source folders after importing", () => {
  it("are exactly as they were: imports only read", async () => {
    writeSkype("2024", { media: { "0-abc.json": "{}", "0-abc.1.png": TINY_PNG } });
    writeViber("first", viberData(), viberMedia());
    const newer = viberData();
    messageOf(newer, 105).media = { path: CLIP, status: "original" };
    writeViber("second", newer, { ...viberMedia(), [CLIP]: "video" });
    const before = snapshot(sourceDir);

    await preview("skype", "2024");
    await run("skype", "2024");
    await run("skype", "2024");
    await run("viber", "first");
    await preview("viber", "second");
    await run("viber", "second");
    const { archive } = await run("viber", "second", { separate: true });
    removeArchive(library, Number(archive.id));

    expect(snapshot(sourceDir)).toEqual(before);
  });
});

describe("removing an archive", () => {
  it("takes its rows and its media, and nothing else", async () => {
    writeSkype("2024", { media: { "0-abc.1.png": TINY_PNG } });
    writeViber("first", viberData(), viberMedia());
    const skype = await run("skype", "2024");
    const viber = await run("viber", "first");
    const sources = snapshot(sourceDir);
    const viberBefore = stored(viber.archive.id, DIRECT);

    expect(removeArchive(library, Number(skype.archive.id))).toBe(true);

    expect(listArchives(library).map((a) => a.id)).toEqual([viber.archive.id]);
    for (const table of ["conversations", "messages", "people", "media", "imports"]) {
      const { n } = library.db
        .query(`SELECT count(*) AS n FROM ${table} WHERE archive_id = ?`)
        .get(Number(skype.archive.id)) as { n: number };
      expect(n).toBe(0);
    }
    expect(existsSync(join(dataDir, "media", skype.archive.id))).toBe(false);
    // The other archive, and the exports both came from, are untouched
    expect(stored(viber.archive.id, DIRECT)).toEqual(viberBefore);
    expect(mediaBytes(viber.archive.id, PHOTO)).toBe("photo-bytes");
    expect(snapshot(sourceDir)).toEqual(sources);
    expect(removeArchive(library, Number(skype.archive.id))).toBe(false);
    expect(removeArchive(library, 999)).toBe(false);
  });

  it("lets the same export be imported again afterwards", async () => {
    writeSkype("2024");
    const first = await run("skype", "2024");
    removeArchive(library, Number(first.archive.id));

    const again = await run("skype", "2024");

    expect(again.action).toBe("new");
    // An ID is never given to another archive
    expect(again.archive.id).not.toBe(first.archive.id);
  });
});

describe("the library over the API", () => {
  const handler = () => createHandler({ library, sources: roots });
  const own = { [WRITE_HEADER]: "1", "Content-Type": "application/json" };
  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = own) =>
    handler()(new Request(`http://chatlens.test${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }));

  it("shows the archives and the source folders, imports, and removes", async () => {
    writeSkype("2024");
    writeViber("first", viberData(), viberMedia());

    let overview = (await (await call("GET", "/api/library")).json()) as LibraryOverview;
    expect(overview.archives).toEqual([]);
    expect(overview.sources.map((s) => [s.source, s.exports.map((e) => e.path)])).toEqual([
      ["skype", ["2024"]],
      ["viber", ["first"]],
      ["gmail", []],
    ]);

    const planned = (await (await call("POST", "/api/imports/preview", { source: "viber", path: "first" })).json()) as ImportPreview;
    expect(planned.action).toBe("new");
    expect(listArchives(library)).toEqual([]);

    const response = await call("POST", "/api/imports", { source: "viber", path: "first" });
    expect(response.status).toBe(200);
    const result = (await response.json()) as ImportResult;
    expect(result.action).toBe("new");

    overview = (await (await call("GET", "/api/library")).json()) as LibraryOverview;
    expect(overview.archives.map((a) => a.id)).toEqual([result.archive.id]);
    expect(overview.archives[0].imports).toHaveLength(1);

    const removed = await call("DELETE", `/api/archives/${result.archive.id}`);
    expect(removed.status).toBe(200);
    expect(listArchives(library)).toEqual([]);
    expect((await call("DELETE", `/api/archives/${result.archive.id}`)).status).toBe(404);
  });

  it("tells the user what went wrong, with a status that says whose fault it is", async () => {
    writeViber("first", viberData());
    write(join(roots.skype!, "broken", "messages.json"), "nope");
    await run("viber", "first");
    const rebuilt = viberData();
    for (const chat of rebuilt.chats) for (const message of chat.messages) message.timestamp += 10_000_000;
    writeViber("rebuilt", rebuilt);

    const missing = await call("POST", "/api/imports", { source: "skype", path: "nowhere" });
    expect(missing.status).toBe(404);
    const broken = await call("POST", "/api/imports", { source: "skype", path: "broken" });
    expect(broken.status).toBe(400);
    expect(((await broken.json()) as { error: string }).error).toContain("JSON");
    const refused = await call("POST", "/api/imports", { source: "viber", path: "rebuilt" });
    expect(refused.status).toBe(409);
    expect((await call("POST", "/api/imports", { source: "viber" })).status).toBe(400);
    expect((await call("POST", "/api/imports/other", { source: "viber", path: "first" })).status).toBe(404);
    expect((await call("DELETE", "/api/archives/abc")).status).toBe(404);

    const apart = await call("POST", "/api/imports", { source: "viber", path: "rebuilt", separate: true });
    expect(((await apart.json()) as ImportResult).action).toBe("new");
  });

  it("changes nothing for a request that isn't the app's own", async () => {
    writeSkype("2024");
    const { archive } = await run("skype", "2024");
    writeSkype("2025", { exportDate: "2025-01-01T00:00:00.000Z" });
    const body = { source: "skype", path: "2025" };
    const before = libraryState();

    const attempts = [
      // A form posted from another site: no header of ours
      await call("POST", "/api/imports", body, { "Content-Type": "application/json" }),
      await call("POST", "/api/imports", body, { "Content-Type": "text/plain" }),
      await call("DELETE", `/api/archives/${archive.id}`, undefined, {}),
      // Our header, but the browser says another site sent it
      await call("POST", "/api/imports", body, { ...own, Origin: "http://evil.example" }),
      await call("DELETE", `/api/archives/${archive.id}`, undefined, { ...own, Origin: "http://evil.example" }),
      await call("DELETE", `/api/archives/${archive.id}`, undefined, { ...own, Origin: "null" }),
    ];

    expect(attempts.map((response) => response.status)).toEqual([403, 403, 403, 403, 403, 403]);
    expect(libraryState()).toEqual(before);

    // The page itself, served from this very address
    const fromApp = await call("POST", "/api/imports/preview", body, { ...own, Origin: "http://chatlens.test" });
    expect(fromApp.status).toBe(200);
    // Our header without a JSON body says nothing to import
    expect((await call("POST", "/api/imports", body, { [WRITE_HEADER]: "1", "Content-Type": "text/plain" })).status).toBe(400);
  });

  it("runs one change at a time: a second import waits for the first, and sees what it did", async () => {
    writeSkype("2024", { count: 300 });
    writeSkype("copy-of-2024", { count: 300 });
    writeViber("first", viberData());
    writeViber("second", viberData());

    // The very same Skype export from two tabs at once: one archive, not two
    const [a, b] = await Promise.all([
      call("POST", "/api/imports", { source: "skype", path: "2024" }),
      call("POST", "/api/imports", { source: "skype", path: "copy-of-2024" }),
    ]);
    const results = [(await a.json()) as ImportResult, (await b.json()) as ImportResult];
    expect(results.map((r) => r.action).sort()).toEqual(["already-imported", "new"]);
    expect(results[0].archive.id).toBe(results[1].archive.id);

    // Two exports of one Viber account at once: the second is merged into the first's archive
    const [c, d] = await Promise.all([
      call("POST", "/api/imports", { source: "viber", path: "first" }),
      call("POST", "/api/imports", { source: "viber", path: "second" }),
    ]);
    const viber = [(await c.json()) as ImportResult, (await d.json()) as ImportResult];
    expect(viber.map((r) => r.action).sort()).toEqual(["merge", "new"]);
    expect(listArchives(library)).toHaveLength(2);
  });

  it("removes an archive only after an import that is under way", async () => {
    writeViber("first", viberData(), viberMedia());
    writeViber("second", viberData(), viberMedia());
    const { archive } = await run("viber", "first");

    // The import is under way (asked for first), and the removal arrives in the middle of it
    const merging = run("viber", "second");
    const removing = call("DELETE", `/api/archives/${archive.id}`);

    // The merge finished whole before the archive went
    expect((await merging).action).toBe("merge");
    expect((await removing).status).toBe(200);
    expect(listArchives(library)).toEqual([]);
    expect(existsSync(join(dataDir, "media", archive.id))).toBe(false);
  });

  it("goes on after a change that failed", async () => {
    writeViber("first", viberData());
    write(join(roots.skype!, "broken", "messages.json"), "nope");

    const [broken, good] = await Promise.all([
      call("POST", "/api/imports", { source: "skype", path: "broken" }),
      call("POST", "/api/imports", { source: "viber", path: "first" }),
    ]);

    expect(broken.status).toBe(400);
    expect(good.status).toBe(200);
  });

  it("offers nothing to import when it was given no source folders", async () => {
    const bare = createHandler({ library });
    const overview = (await (await bare(new Request("http://chatlens.test/api/library"))).json()) as LibraryOverview;
    expect(overview.sources.every((s) => !s.configured && s.exports.length === 0)).toBe(true);
    const response = await bare(
      new Request("http://chatlens.test/api/imports", { method: "POST", headers: own, body: JSON.stringify({ source: "skype", path: "" }) }),
    );
    expect(response.status).toBe(404);
  });
});

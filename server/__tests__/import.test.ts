import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { dirname, join, relative } from "node:path";
import { CONVERSATION_ID, OWNER_ID, createSyntheticExport } from "../../src/__tests__/fixtures/syntheticExport";
import viberSample from "../../src/__tests__/fixtures/viberSample.json";
import type { ViberExport, ViberMessage, ViberMsg } from "../../src/sources/viber/types";
import type { ImportPreview, ImportResult, LibraryOverview } from "../../src/storage/types";
import { createHandler, isKnownHost, WRITE_HEADER } from "../http";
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

/** The file by which the library knows a media folder for one it made itself. */
const OWNER_FILE = ".chatlens-media";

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

const run = (source: string, path: string, options?: { separate?: boolean; token?: string }) =>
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
      counts: { added: fullCount - olderCount, updated: 0, unchanged: olderCount, keptMissing: 0, conflicting: 0 },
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

    expect(again.counts).toEqual({ added: 0, updated: 0, unchanged: total, keptMissing: 0, conflicting: 0 });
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
    expect(readdirSync(join(dataDir, "media", archive.id)).filter((name) => name !== OWNER_FILE).sort()).toEqual(rows.sort());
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
    if (plan.refusal?.reason !== "renumbered") throw new Error("expected the merge to be refused as renumbered");
    expect(plan.refusal.mismatched).toBe(plan.refusal.overlapping);
    expect(plan.refusal.overlapping).toBeGreaterThan(0);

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
    write(join(dataDir, "media", String(id), OWNER_FILE), `${library.id}\n`);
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
    handler()(new Request(`http://127.0.0.1${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }));
  /** Asks what an import would do, as the Library screen does before anything else. */
  const previewOf = async (source: string, path: string) =>
    (await (await call("POST", "/api/imports/preview", { source, path })).json()) as ImportPreview;
  /** Confirms a preview: the import is asked for with the preview's token. */
  const confirm = (planned: ImportPreview, extra: { separate?: boolean } = {}) =>
    call("POST", "/api/imports", { source: planned.source, path: planned.path, token: planned.token, ...extra });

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

    const planned = await previewOf("viber", "first");
    expect(planned.action).toBe("new");
    expect(planned.token).toMatch(/^[0-9a-f]{64}$/);
    expect(listArchives(library)).toEqual([]);

    const response = await confirm(planned);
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

    const missing = await call("POST", "/api/imports/preview", { source: "skype", path: "nowhere" });
    expect(missing.status).toBe(404);
    const broken = await call("POST", "/api/imports/preview", { source: "skype", path: "broken" });
    expect(broken.status).toBe(400);
    expect(((await broken.json()) as { error: string }).error).toContain("JSON");
    expect((await call("POST", "/api/imports", { source: "viber" })).status).toBe(400);
    expect((await call("POST", "/api/imports/other", { source: "viber", path: "first" })).status).toBe(404);
    expect((await call("DELETE", "/api/archives/abc")).status).toBe(404);

    // A refused merge stays refused when confirmed as it is, and can be stored apart
    const planned = await previewOf("viber", "rebuilt");
    expect(planned.action).toBe("refused");
    const refused = await confirm(planned);
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { error: string }).error).toContain("doesn't match the archive");
    const apart = await confirm(planned, { separate: true });
    expect(((await apart.json()) as ImportResult).action).toBe("new");
  });

  it("imports nothing without the token of a preview", async () => {
    writeSkype("2024");
    const before = libraryState();

    for (const body of [
      { source: "skype", path: "2024" },
      { source: "skype", path: "2024", token: "" },
      { source: "skype", path: "2024", token: 7 },
    ]) {
      const response = await call("POST", "/api/imports", body);
      expect(response.status).toBe(400);
      expect(((await response.json()) as { error: string }).error).toContain("token of its preview");
    }
    // A made-up token is not one this export's preview gave
    expect((await call("POST", "/api/imports", { source: "skype", path: "2024", token: "0".repeat(64) })).status).toBe(409);
    expect(libraryState()).toEqual(before);
  });

  it("refuses an import when the export changed after its preview", async () => {
    writeViber("first", viberData());
    const planned = await previewOf("viber", "first");
    // The export is replaced by another before the user confirms
    const other = viberData();
    messageOf(other, 101).text = "not what was previewed";
    await Bun.sleep(5);
    writeViber("first", other);

    const response = await confirm(planned);

    expect(response.status).toBe(409);
    expect(((await response.json()) as { error: string }).error).toContain("changed since this import was previewed");
    expect(listArchives(library)).toEqual([]);
    // A fresh preview is what it takes
    expect((await confirm(await previewOf("viber", "first"))).status).toBe(200);
  });

  it("refuses an import when the archive it would go into changed after its preview", async () => {
    writeViber("first", viberData());
    const edited = viberData();
    messageOf(edited, 101).text = "edited";
    writeViber("second", edited);
    const third = viberData();
    third.chats[0].messages.push({ id: 999, timestamp: 1700009990000, authorId: 2, outgoing: false, kind: "text", text: "later" });
    writeViber("third", third);
    const { archive } = await run("viber", "first");

    // Previewed as a merge with one edit…
    const planned = await previewOf("viber", "second");
    expect(planned).toMatchObject({ action: "merge", counts: { updated: 1 } });
    // …then another browser merges something else into the same archive
    await run("viber", "third");
    const before = libraryState();

    const response = await confirm(planned);

    expect(response.status).toBe(409);
    expect(libraryState()).toEqual(before);
    expect(stored(archive.id, DIRECT).find((m) => m.id === "101")!.body.text).not.toBe("edited");
  });

  it("refuses a new archive that would by now be a merge, and a merge whose archive is gone", async () => {
    writeViber("first", viberData());
    writeViber("second", viberData());

    // Previewed as new, while the library had no archive of this account
    const asNew = await previewOf("viber", "second");
    expect(asNew.action).toBe("new");
    const { archive } = await run("viber", "first");
    expect((await confirm(asNew)).status).toBe(409);
    expect(listArchives(library)).toHaveLength(1);

    // Previewed as a merge, and then the archive is removed
    const asMerge = await previewOf("viber", "second");
    expect(asMerge.action).toBe("merge");
    removeArchive(library, Number(archive.id));
    expect((await confirm(asMerge)).status).toBe(409);
    expect(listArchives(library)).toEqual([]);
  });

  it("changes nothing for a request that isn't the app's own", async () => {
    writeSkype("2024");
    const { archive } = await run("skype", "2024");
    writeSkype("2025", { exportDate: "2025-01-01T00:00:00.000Z" });
    const planned = await previewOf("skype", "2025");
    const body = { source: "skype", path: "2025", token: planned.token };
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
    const fromApp = await call("POST", "/api/imports/preview", body, { ...own, Origin: "http://127.0.0.1" });
    expect(fromApp.status).toBe(200);
    // Our header without a JSON body says nothing to import
    expect((await call("POST", "/api/imports", body, { [WRITE_HEADER]: "1", "Content-Type": "text/plain" })).status).toBe(400);
  });

  it("answers only to a name it goes by, so a rebound name gets nothing", async () => {
    writeSkype("2024");
    const { archive } = await run("skype", "2024");
    const before = libraryState();
    const ask = (host: string, path = "/api/archives", init: RequestInit = {}, allowedHosts: string[] = []) =>
      createHandler({ library, sources: roots, allowedHosts })(
        new Request(`http://placeholder${path}`, { ...init, headers: { ...(init.headers ?? {}), Host: host } }),
      );

    // An attacker's name that now resolves to this server: reads and changes alike
    for (const host of ["evil.example", "evil.example:4180", "chatlens.evil.example", "127.0.0.1.evil.example"]) {
      expect((await ask(host)).status).toBe(403);
      expect((await ask(host, "/")).status).toBe(403);
      expect((await ask(host, `/api/archives/${archive.id}`, { method: "DELETE", headers: { ...own, Origin: `http://${host}` } })).status).toBe(403);
    }
    expect(libraryState()).toEqual(before);

    // Its addresses, localhost, and this machine's own name
    for (const host of ["127.0.0.1", "127.0.0.1:4180", "192.168.1.20:4180", "localhost:4180", "[::1]:4180", hostname(), `${hostname()}.local:4180`]) {
      expect((await ask(host)).status).toBe(200);
    }
    // A name the owner listed, however it is written
    expect((await ask("Chats.Home.Example:4180", "/api/archives", {}, ["chats.home.example"])).status).toBe(200);
    expect((await ask("other.home.example", "/api/archives", {}, ["chats.home.example"])).status).toBe(403);
    expect((await ask("anything.example", "/api/archives", {}, ["*"])).status).toBe(200);
  });

  it("carries out an import that was previewed while another was running, if nothing it saw changed", async () => {
    writeSkype("2024", { count: 300 });
    writeViber("first", viberData());
    const skype = await previewOf("skype", "2024");
    const viber = await previewOf("viber", "first");

    // Two tabs confirm at once: each waits its turn, and neither touches the other's archive
    const [a, b] = await Promise.all([confirm(skype), confirm(viber)]);

    expect([a.status, b.status]).toEqual([200, 200]);
    expect(listArchives(library)).toHaveLength(2);
  });

  it("lets only one of two tabs import the same thing they both previewed", async () => {
    writeSkype("2024");
    writeSkype("copy-of-2024");
    const first = await previewOf("skype", "2024");
    const second = await previewOf("skype", "copy-of-2024");
    expect([first.action, second.action]).toEqual(["new", "new"]);

    const [a, b] = await Promise.all([confirm(first), confirm(second)]);

    // The second finds the library is no longer as its preview said: it is already there
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect(listArchives(library)).toHaveLength(1);
    expect((await previewOf("skype", "copy-of-2024")).action).toBe("already-imported");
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
    const { exportData } = createSyntheticExport(20);
    const list = exportData.conversations[1].MessageList;
    list.push({ ...list[0] });
    write(join(roots.skype!, "broken", "messages.json"), JSON.stringify(exportData));
    const broken = await previewOf("skype", "broken");
    const good = await previewOf("viber", "first");

    const [a, b] = await Promise.all([confirm(broken), confirm(good)]);

    expect(a.status).toBe(500);
    expect(((await a.json()) as { error: string }).error).toContain("Nothing was changed");
    expect(b.status).toBe(200);
    expect(listArchives(library)).toHaveLength(1);
  });

  it("offers nothing to import when it was given no source folders", async () => {
    const bare = createHandler({ library });
    const overview = (await (await bare(new Request("http://127.0.0.1/api/library"))).json()) as LibraryOverview;
    expect(overview.sources.every((s) => !s.configured && s.exports.length === 0)).toBe(true);
    const response = await bare(
      new Request("http://127.0.0.1/api/imports/preview", { method: "POST", headers: own, body: JSON.stringify({ source: "skype", path: "" }) }),
    );
    expect(response.status).toBe(404);
  });
});

describe("exports out of order", () => {
  const dated = (exportedAt: string, change?: (data: ViberExport) => void) => {
    const data = viberData();
    data.exportedAt = exportedAt;
    change?.(data);
    return data;
  };

  it("never lets an older export undo what a newer one brought", async () => {
    // December: message 101 as edited, Alice renamed, one more message, a sharper file
    const december = dated("2025-12-01T00:00:00Z", (data) => {
      Object.assign(messageOf(data, 101), { text: "edited in December", edited: true });
      data.contacts!["2"].name = "Alice December";
      directChat(data).title = "Alice December";
      directChat(data).messages.push({ id: 900, timestamp: 1764000000000, authorId: 2, outgoing: false, kind: "text", text: "sent in November" });
    });
    writeViber("december", december, { ...viberMedia(), [CLIP_THUMB]: "december thumbnail" });
    // October: the same account, as it was before
    writeViber("october", dated("2025-10-01T00:00:00Z"), viberMedia());
    const { archive } = await run("viber", "december");
    const before = libraryState();

    const plan = await preview("viber", "october");

    expect(plan.action).toBe("refused");
    expect(plan.refusal).toEqual({
      reason: "older",
      exportedAt: "2025-10-01T00:00:00Z",
      archiveExportedAt: "2025-12-01T00:00:00Z",
    });
    await expect(run("viber", "october")).rejects.toThrow(/older than what the archive already has/);
    await run("viber", "october").catch((error) => expect((error as ImportError).status).toBe(409));

    // Content, names, files, what is noted missing, and the archive's own date: all as they were
    expect(libraryState()).toEqual(before);
    expect(stored(archive.id, DIRECT).find((m) => m.id === "101")!.body.text).toBe("edited in December");
    expect(stored(archive.id, DIRECT).some((m) => m.id === "900" && m.missingSince === null)).toBe(true);
    expect(readArchive(library, Number(archive.id))!.people["viber:2"].name).toBe("Alice December");
    expect(mediaBytes(archive.id, CLIP_THUMB)).toBe("december thumbnail");
    expect(listArchives(library)[0].exportedAt).toBe("2025-12-01T00:00:00Z");

    // It can still be kept, on its own
    const apart = await run("viber", "october", { separate: true });
    expect(apart.action).toBe("new");
    expect(stored(apart.archive.id, DIRECT).find((m) => m.id === "101")!.body.text).not.toBe("edited in December");
    expect(libraryState().messages.filter((m) => (m as { archive_id: number }).archive_id === Number(archive.id))).toEqual(before.messages);
  });

  it("takes exports in order, and the same export again", async () => {
    writeViber("october", dated("2025-10-01T00:00:00Z"));
    writeViber("december", dated("2025-12-01T00:00:00Z"));
    await run("viber", "october");

    expect((await run("viber", "december")).action).toBe("merge");
    expect((await run("viber", "december")).action).toBe("merge");
    expect(listArchives(library)[0].exportedAt).toBe("2025-12-01T00:00:00Z");
  });

  it("merges nothing when either date is missing or unreadable, since the order is unknown", async () => {
    writeViber("dated", dated("2025-10-01T00:00:00Z"));
    const undated = viberData();
    delete undated.exportedAt;
    writeViber("undated", undated);
    writeViber("garbled", dated("last Tuesday"));
    const { archive } = await run("viber", "dated");
    const before = libraryState();

    for (const path of ["undated", "garbled"]) {
      const plan = await preview("viber", path);
      expect(plan).toMatchObject({ action: "refused", archiveId: archive.id, refusal: { reason: "undated" } });
      await expect(run("viber", path)).rejects.toThrow(/can't be told which is newer/);
    }
    expect(libraryState()).toEqual(before);

    // An undated export that is the first of its account is stored; nothing merges into it
    removeArchive(library, Number(archive.id));
    expect((await run("viber", "undated")).action).toBe("new");
    expect((await preview("viber", "dated")).refusal).toEqual({ reason: "undated" });
  });
});

describe("a merge the server didn't live to finish", () => {
  it("doesn't stand in the way of the next import, and leaves no file behind", async () => {
    writeViber("first", viberData(), viberMedia());
    const newer = viberData();
    messageOf(newer, 105).media = { path: CLIP, status: "original" };
    writeViber("second", newer, { ...viberMedia(), [CLIP]: "the-whole-video" });
    const { archive } = await run("viber", "first");
    const dir = join(dataDir, "media", archive.id);
    const kept = readdirSync(dir).sort();

    // As a crash between copying the media and writing the rows leaves things: files on
    // disk that no row points at, under whatever names that attempt used
    writeFileSync(join(dir, "i2-000000.mp4"), "half a video");
    writeFileSync(join(dir, "mdeadbeef0000-000000.mp4"), "half a video");
    library.close();
    library = openLibrary(dataDir);

    // What no row points at is gone, and every file a row points at is still there
    expect(readdirSync(dir).sort()).toEqual(kept);
    for (const key of [PHOTO, CLIP_THUMB, STICKER]) expect(findMedia(library, Number(archive.id), key)).not.toBeNull();
    expect(mediaBytes(archive.id, PHOTO)).toBe("photo-bytes");

    const result = await run("viber", "second");
    expect(result.action).toBe("merge");
    expect(mediaBytes(archive.id, CLIP)).toBe("the-whole-video");
  });

  it("imports even with the leftover still there: no two attempts use the same names", async () => {
    writeViber("first", viberData(), viberMedia());
    const newer = viberData();
    messageOf(newer, 105).media = { path: CLIP, status: "original" };
    writeViber("second", newer, { ...viberMedia(), [CLIP]: "the-whole-video" });
    writeViber("third", newer, { ...viberMedia(), [CLIP]: "the-whole-video, remastered" });
    const { archive } = await run("viber", "first");
    const dir = join(dataDir, "media", archive.id);
    // Leftovers named as every scheme so far would name the next attempt's files
    for (const name of ["i2-000000.mp4", "i3-000000.mp4", "000003.mp4"]) writeFileSync(join(dir, name), "leftover");

    expect((await run("viber", "second")).action).toBe("merge");
    expect((await run("viber", "third")).action).toBe("merge");
    expect(mediaBytes(archive.id, CLIP)).toBe("the-whole-video, remastered");
  });

  it("clears the folder of a removed archive that couldn't be removed at the time, and nothing it didn't make", async () => {
    writeSkype("2024", { media: { "0-abc.1.png": TINY_PNG } });
    writeViber("first", viberData(), viberMedia());
    const skype = await run("skype", "2024");
    const viber = await run("viber", "first");
    // The rows of the Skype archive are gone, but its folder stayed behind
    library.db.query("DELETE FROM archives WHERE id = ?").run(Number(skype.archive.id));
    // A folder numbered past anything this library ever held, and one that isn't a number
    write(join(dataDir, "media", "999", "sentinel.txt"), "not the library's");
    write(join(dataDir, "media", "notes", "sentinel.txt"), "not the library's");
    write(join(dataDir, "media", "loose.txt"), "not the library's");
    library.close();

    library = openLibrary(dataDir);

    expect(existsSync(join(dataDir, "media", skype.archive.id))).toBe(false);
    expect(readFileSync(join(dataDir, "media", "999", "sentinel.txt"), "utf8")).toBe("not the library's");
    expect(existsSync(join(dataDir, "media", "notes", "sentinel.txt"))).toBe(true);
    expect(existsSync(join(dataDir, "media", "loose.txt"))).toBe(true);
    expect(mediaBytes(viber.archive.id, PHOTO)).toBe("photo-bytes");
  });
});

describe("media a merge must not touch, and media it must", () => {
  it("keeps the files of a chat the newer export no longer has at all", async () => {
    const GROUP_FILE = "media/Weekend Plans/2023-11-15_201_plan.jpg";
    const older = viberData();
    const group = older.chats.find((chat) => chat.id === 20)!;
    group.messages[0].media = { path: GROUP_FILE, status: "original", name: "plan.jpg" };
    group.messages[0].kind = "image";
    writeViber("first", older, { ...viberMedia(), [GROUP_FILE]: "the plan" });
    // The newer export has lost the whole chat, and has another file under that very name
    const newer = viberData();
    newer.chats = newer.chats.filter((chat) => chat.id !== 20);
    writeViber("second", newer, { ...viberMedia(), [GROUP_FILE]: "something else, longer" });
    const { archive } = await run("viber", "first");

    await run("viber", "second");

    const kept = stored(archive.id, "viber:20");
    expect(kept).toHaveLength(group.messages.length);
    expect(kept.some((m) => m.body.media?.path === GROUP_FILE)).toBe(true);
    expect(mediaBytes(archive.id, GROUP_FILE)).toBe("the plan");
  });

  it("takes a file whose contents changed though its size didn't", async () => {
    writeViber("first", viberData(), { ...viberMedia(), [CLIP_THUMB]: "thumb-AAAA" });
    writeViber("second", viberData(), { ...viberMedia(), [CLIP_THUMB]: "thumb-BBBB" });
    writeViber("third", viberData(), { ...viberMedia(), [CLIP_THUMB]: "thumb-BBBB" });
    const { archive } = await run("viber", "first");
    const first = findMedia(library, Number(archive.id), CLIP_THUMB)!.file;

    await run("viber", "second");

    expect(mediaBytes(archive.id, CLIP_THUMB)).toBe("thumb-BBBB");
    const second = findMedia(library, Number(archive.id), CLIP_THUMB)!.file;
    expect(second).not.toBe(first);
    expect(existsSync(first)).toBe(false);

    // The same contents again are not a change
    await run("viber", "third");
    expect(findMedia(library, Number(archive.id), CLIP_THUMB)!.file).toBe(second);
  });

  it("records what each stored file holds, from the copy it keeps", async () => {
    writeViber("first", viberData(), viberMedia());
    const { archive } = await run("viber", "first");
    const rows = library.db
      .query("SELECT key, path, size, sha256 FROM media WHERE archive_id = ?")
      .all(Number(archive.id)) as { key: string; path: string; size: number; sha256: string }[];

    expect(rows).toHaveLength(3);
    for (const row of rows) {
      const bytes = readFileSync(join(dataDir, "media", row.path));
      expect(row.size).toBe(bytes.length);
      expect(row.sha256).toBe(new Bun.CryptoHasher("sha256").update(bytes).digest("hex"));
    }
  });

  it("works out the hash of a file stored before hashes were kept", async () => {
    writeViber("first", viberData(), { ...viberMedia(), [CLIP_THUMB]: "thumb-AAAA" });
    writeViber("same", viberData(), { ...viberMedia(), [CLIP_THUMB]: "thumb-AAAA" });
    writeViber("other", viberData(), { ...viberMedia(), [CLIP_THUMB]: "thumb-BBBB" });
    const { archive } = await run("viber", "first");
    library.db.query("UPDATE media SET sha256 = NULL").run();
    const file = findMedia(library, Number(archive.id), CLIP_THUMB)!.file;

    await run("viber", "same");
    expect(findMedia(library, Number(archive.id), CLIP_THUMB)!.file).toBe(file);
    await run("viber", "other");
    expect(mediaBytes(archive.id, CLIP_THUMB)).toBe("thumb-BBBB");
  });
});

describe("a message whose number means something else in the newer export", () => {
  it("is left as the archive has it, with its file and reactions, and is counted", async () => {
    // Enough messages that one disagreement stays under the share that refuses the merge
    const base = viberData();
    const many: ViberMessage[] = Array.from({ length: 150 }, (_, i) => ({
      id: 5000 + i,
      timestamp: 1700100000000 + i * 60000,
      authorId: 2,
      outgoing: false,
      kind: "text",
      text: `filler ${i}`,
    }));
    directChat(base).messages.push(...many);
    writeViber("first", base, viberMedia());
    const newer = structuredClone(base);
    // 104 (a photo, in the archive) is another message altogether here
    Object.assign(messageOf(newer, 104), { timestamp: 1700090000000, kind: "text", text: "a different message", caption: undefined });
    delete messageOf(newer, 104).media;
    writeViber("second", newer, { [CLIP_THUMB]: "thumb", [STICKER]: TINY_PNG, [PHOTO]: "another file under its name!" });
    const { archive } = await run("viber", "first");
    const before = stored(archive.id, DIRECT).find((m) => m.id === "104")!;

    const plan = await preview("viber", "second");
    expect(plan).toMatchObject({ action: "merge", counts: { conflicting: 1, added: 0 } });
    const result = await run("viber", "second");

    expect(result.counts!.conflicting).toBe(1);
    const after = stored(archive.id, DIRECT).find((m) => m.id === "104")!;
    expect(after.body).toEqual(before.body);
    expect(mediaBytes(archive.id, PHOTO)).toBe("photo-bytes");
    expect(describeArchives(library)[0].imports[0].conflicting).toBe(1);
  });
});

describe("links in a source folder", () => {
  it("doesn't take a linked file for an export", async () => {
    const outside = tempDir("outside");
    try {
      write(join(outside, "secret.json"), JSON.stringify(viberData()));
      mkdirSync(join(roots.viber!, "linked"));
      symlinkSync(join(outside, "secret.json"), join(roots.viber!, "linked", "viber_export.json"));
      write(join(outside, "messages.json"), JSON.stringify(createSyntheticExport(5).exportData));
      mkdirSync(join(roots.skype!, "linked"));
      symlinkSync(join(outside, "messages.json"), join(roots.skype!, "linked", "messages.json"));

      const [skype, viber] = scanSources(roots);
      expect(skype.exports).toEqual([]);
      expect(viber.exports).toEqual([]);
      await expect(run("viber", "linked")).rejects.toThrow(/no such export/);
      await expect(preview("skype", "linked")).rejects.toThrow(/no such export/);
      expect(listArchives(library)).toEqual([]);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("imports nothing through a linked media folder, a linked folder inside it, or a linked file", async () => {
    const outside = tempDir("outside");
    try {
      write(join(outside, "private", "passwords.txt"), "secret");
      write(join(outside, "one.txt"), "secret");

      // The whole media folder is a link
      writeViber("whole", viberData());
      symlinkSync(join(outside, "private"), join(roots.viber!, "whole", "media"));
      // A folder inside media is a link, and so is a file
      writeViber("inside", viberData(), { [PHOTO]: "photo-bytes" });
      symlinkSync(join(outside, "private"), join(roots.viber!, "inside", "media", "linked-folder"));
      symlinkSync(join(outside, "one.txt"), join(roots.viber!, "inside", "media", "linked.txt"));
      // Skype's flat media folder as a link
      writeSkype("skype-linked");
      symlinkSync(join(outside, "private"), join(roots.skype!, "skype-linked", "media"));

      expect(await preview("viber", "whole")).toMatchObject({ action: "new", mediaFiles: 0 });
      const whole = await run("viber", "whole", { separate: true });
      const inside = await run("viber", "inside", { separate: true });
      const skype = await run("skype", "skype-linked");

      expect(readArchive(library, Number(whole.archive.id))!.mediaKeys).toEqual([]);
      expect(readArchive(library, Number(inside.archive.id))!.mediaKeys).toEqual([PHOTO]);
      expect(readArchive(library, Number(skype.archive.id))!.mediaKeys).toEqual([]);
      // Not one byte of what the links lead to is in the library
      for (const contents of Object.values(snapshot(join(dataDir, "media")))) {
        expect(Buffer.from(contents.split(":")[2], "base64").toString()).not.toContain("secret");
      }
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("imports nothing from an export reached through a linked folder", async () => {
    const outside = tempDir("outside");
    try {
      write(join(outside, "export", "viber_export.json"), JSON.stringify(viberData()));
      symlinkSync(join(outside, "export"), join(roots.viber!, "elsewhere"));

      expect(scanSources(roots)[1].exports).toEqual([]);
      await expect(run("viber", "elsewhere")).rejects.toThrow(/no such export/);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });
});

describe("a change that is made but can't be tidied up after", () => {
  /** Makes a folder impossible to empty, as a failing disk or a wrong owner would. */
  function lock(dir: string) {
    chmodSync(dir, 0o555);
    return () => chmodSync(dir, 0o755);
  }

  it("still removes the archive, says so, and clears its folder the next time the library opens", async () => {
    writeSkype("2024", { media: { "0-abc.1.png": TINY_PNG } });
    const { archive } = await run("skype", "2024");
    const dir = join(dataDir, "media", archive.id);
    const unlock = lock(dir);
    let response: Response;
    try {
      response = await createHandler({ library, sources: roots })(
        new Request(`http://127.0.0.1/api/archives/${archive.id}`, { method: "DELETE", headers: { [WRITE_HEADER]: "1" } }),
      );
    } finally {
      unlock();
    }

    // The archive is gone, and the answer says so: not that nothing was changed
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ removed: archive.id });
    expect(listArchives(library)).toEqual([]);
    expect(existsSync(dir)).toBe(true);

    library.close();
    library = openLibrary(dataDir);
    expect(existsSync(dir)).toBe(false);
  });

  it("still makes the merge, and clears the file it replaced the next time the library opens", async () => {
    writeViber("first", viberData(), viberMedia());
    writeViber("second", viberData(), { ...viberMedia(), [CLIP_THUMB]: "a sharper thumbnail" });
    const { archive } = await run("viber", "first");
    const dir = join(dataDir, "media", archive.id);
    const old = findMedia(library, Number(archive.id), CLIP_THUMB)!.file;

    // The folder takes the new file, then stops letting anything be removed
    const copy = library.db.transaction;
    let unlock = () => {};
    library.db.transaction = ((work: () => void) => {
      const inner = copy.call(library.db, work);
      return () => {
        inner();
        unlock = lock(dir);
      };
    }) as typeof library.db.transaction;
    let result;
    try {
      result = await run("viber", "second");
    } finally {
      library.db.transaction = copy;
      unlock();
    }

    expect(result.action).toBe("merge");
    expect(mediaBytes(archive.id, CLIP_THUMB)).toBe("a sharper thumbnail");
    expect(existsSync(old)).toBe(true);

    library.close();
    library = openLibrary(dataDir);
    expect(existsSync(old)).toBe(false);
    expect(mediaBytes(archive.id, CLIP_THUMB)).toBe("a sharper thumbnail");
  });
});

describe("folders the library didn't make", () => {
  it("survive a failed import that wanted their number, and the next time the library opens", async () => {
    writeSkype("first", { media: { "0-abc.1.png": TINY_PNG } });
    const first = await run("skype", "first");
    // Restored from a backup, or left by something else: where the next archive would go
    const next = String(Number(first.archive.id) + 1);
    write(join(dataDir, "media", next, "sentinel.txt"), "from a backup");
    writeSkype("second", { exportDate: "2025-01-01T00:00:00.000Z", media: { "0-def.1.png": TINY_PNG } });

    await expect(run("skype", "second")).rejects.toThrow();
    // The number has been given out by now, though no archive ever had the folder
    expect(readFileSync(join(dataDir, "media", next, "sentinel.txt"), "utf8")).toBe("from a backup");

    library.close();
    library = openLibrary(dataDir);
    expect(readFileSync(join(dataDir, "media", next, "sentinel.txt"), "utf8")).toBe("from a backup");
    expect(readdirSync(join(dataDir, "media", next))).toEqual(["sentinel.txt"]);

    // And again after more imports and another restart
    const later = await run("skype", "second");
    expect(later.action).toBe("new");
    library.close();
    library = openLibrary(dataDir);
    expect(readFileSync(join(dataDir, "media", next, "sentinel.txt"), "utf8")).toBe("from a backup");
    expect(mediaBytes(later.archive.id, "0-def.1.png").length).toBeGreaterThan(0);
  });

  it("are not taken for the library's own because another library marked them", async () => {
    writeSkype("first");
    const first = await run("skype", "first");
    const foreign = join(dataDir, "media", String(Number(first.archive.id) + 5));
    write(join(foreign, OWNER_FILE), "some-other-library\n");
    write(join(foreign, "000000.png"), "another library's file");
    // Removing an archive whose folder isn't the library's leaves the folder be
    const taken = join(dataDir, "media", first.archive.id);
    write(join(taken, "sentinel.txt"), "not the library's");

    removeArchive(library, Number(first.archive.id));
    library.close();
    library = openLibrary(dataDir);

    expect(readFileSync(join(foreign, "000000.png"), "utf8")).toBe("another library's file");
    expect(readFileSync(join(taken, "sentinel.txt"), "utf8")).toBe("not the library's");
  });

  it("are not written into by a merge", async () => {
    writeViber("first", viberData());
    const { archive } = await run("viber", "first");
    // The archive had no media, and something else sits where its folder would go
    write(join(dataDir, "media", archive.id, "sentinel.txt"), "not the library's");
    writeViber("second", viberData(), viberMedia());
    const before = libraryState();

    await expect(run("viber", "second")).rejects.toThrow(/was not made by this library/);

    expect(libraryState()).toEqual(before);
    expect(readdirSync(join(dataDir, "media", archive.id))).toEqual(["sentinel.txt"]);
  });

  it("keep the mark of the library's own folders out of what it serves and tidies", async () => {
    writeViber("first", viberData(), viberMedia());
    const { archive } = await run("viber", "first");
    const dir = join(dataDir, "media", archive.id);
    expect(readFileSync(join(dir, OWNER_FILE), "utf8").trim()).toBe(library.id);

    library.close();
    library = openLibrary(dataDir);

    expect(existsSync(join(dir, OWNER_FILE))).toBe(true);
    expect(readArchive(library, Number(archive.id))!.mediaKeys).not.toContain(OWNER_FILE);
    expect(findMedia(library, Number(archive.id), OWNER_FILE)).toBeNull();
  });
});

describe("what a preview's token stands for", () => {
  const tokenOf = async (source: string, path: string) => (await preview(source, path)).token;

  it("is the same for the same export against the same library, and nothing else", async () => {
    writeViber("first", viberData(), viberMedia());
    const first = await tokenOf("viber", "first");
    expect(await tokenOf("viber", "first")).toBe(first);

    // The same bytes written again: the same export
    writeViber("first", viberData());
    expect(await tokenOf("viber", "first")).toBe(first);
  });

  it("changes when only an attachment was added, removed or replaced", async () => {
    writeViber("first", viberData(), viberMedia());
    const planned = await preview("viber", "first");
    const dir = join(roots.viber!, "first");
    const changes: [string, () => void][] = [
      ["a file added", () => write(join(dir, "media", "Alice Example", "extra.jpg"), "extra")],
      ["a file removed", () => rmSync(join(dir, STICKER))],
      // The same size, other contents, written later
      ["a file replaced", () => write(join(dir, PHOTO), "PHOTO-BYTES")],
    ];

    for (const [what, change] of changes) {
      await Bun.sleep(5);
      change();
      const now = await preview("viber", "first");
      expect(`${what}: ${now.token === planned.token}`).toBe(`${what}: false`);
      await expect(run("viber", "first", { token: planned.token })).rejects.toThrow(/changed since this import was previewed/);
      // Put back as it was for the next one
      rmSync(dir, { recursive: true, force: true });
      writeViber("first", viberData(), viberMedia());
    }
    expect(listArchives(library)).toEqual([]);
  });

  it("changes when the export's file says something else at the same size", async () => {
    writeViber("first", viberData());
    const planned = await preview("viber", "first");
    const other = viberData();
    messageOf(other, 101).text = "Hello THERE\nsecond line";
    writeViber("first", other);
    expect(statSync(join(roots.viber!, "first", "viber_export.json")).size).toBe(
      Buffer.byteLength(JSON.stringify(viberData())),
    );

    await expect(run("viber", "first", { token: planned.token })).rejects.toThrow(/changed since this import was previewed/);
  });

  it("describes the archive as it was when the counts were worked out, not as an import left it meanwhile", async () => {
    writeViber("first", viberData(), viberMedia());
    const edited = viberData();
    messageOf(edited, 101).text = "edited";
    writeViber("second", edited, viberMedia());
    const more = viberData();
    directChat(more).messages.push({ id: 999, timestamp: 1700009990000, authorId: 2, outgoing: false, kind: "text", text: "later" });
    writeViber("third", more, viberMedia());
    const { archive } = await run("viber", "first");

    // A preview is being worked out (it hashes the media it compares) when another
    // browser's import is asked for
    const previewing = preview("viber", "second");
    const importing = run("viber", "third");
    const [planned] = await Promise.all([previewing, importing]);

    // What it shows is the archive before that import: one edit, nothing kept as missing
    expect(planned).toMatchObject({ action: "merge", counts: { added: 0, updated: 1, keptMissing: 0 } });
    // And its token is of that same archive, so it can no longer be confirmed
    await expect(run("viber", "second", { token: planned.token })).rejects.toThrow(/changed since this import was previewed/);
    expect(stored(archive.id, DIRECT).find((m) => m.id === "101")!.body.text).not.toBe("edited");

    // A preview asked for now sees the archive as the import left it
    const fresh = await preview("viber", "second");
    expect(fresh.counts).toMatchObject({ updated: 1, keptMissing: 1 });
    expect((await run("viber", "second", { token: fresh.token })).action).toBe("merge");
  });

  it("is worked out in turn: a preview asked for during an import sees the import's result", async () => {
    writeViber("first", viberData());
    writeViber("second", viberData());

    const importing = run("viber", "first");
    const planned = await preview("viber", "second");
    await importing;

    // Not "new", as it would have been against the library the import started from
    expect(planned.action).toBe("merge");
    expect((await run("viber", "second", { token: planned.token })).action).toBe("merge");
  });
});

describe("a message the newer export has another message in place of, again", () => {
  /** A chat long enough that one disagreement doesn't refuse the merge. */
  function longChat() {
    const data = viberData();
    const many: ViberMessage[] = Array.from({ length: 150 }, (_, i) => ({
      id: 5000 + i,
      timestamp: 1700100000000 + i * 60000,
      authorId: 2,
      outgoing: false,
      kind: "text",
      text: `filler ${i}`,
    }));
    directChat(data).messages.push(...many);
    return data;
  }

  it("stays where its own time puts it, not where the export has its number", async () => {
    writeViber("first", longChat());
    const newer = longChat();
    // 103 is, in this export, a message sent much later
    messageOf(newer, 103).timestamp = 1700100000000 + 75 * 60000 + 1;
    directChat(newer).messages.sort((a, b) => a.timestamp - b.timestamp);
    writeViber("second", newer);
    const { archive } = await run("viber", "first");
    const before = stored(archive.id, DIRECT).map((m) => m.id);

    const result = await run("viber", "second");

    expect(result.counts!.conflicting).toBe(1);
    // The order the archive had, which is the order of the messages' own times
    expect(stored(archive.id, DIRECT).map((m) => m.id)).toEqual(before);
    const times = stored(archive.id, DIRECT).map((m) => m.body.timestamp);
    expect(times).toEqual([...times].sort((a, b) => b - a));
  });

  it("keeps the note that it was missing: what came back under its number isn't it", async () => {
    writeViber("first", longChat());
    const without = longChat();
    directChat(without).messages = directChat(without).messages.filter((m) => m.id !== 103);
    writeViber("second", without);
    const reused = longChat();
    Object.assign(messageOf(reused, 103), { timestamp: 1700100000000 + 75 * 60000 + 1, text: "another message under an old number" });
    directChat(reused).messages.sort((a, b) => a.timestamp - b.timestamp);
    writeViber("third", reused);
    const { archive } = await run("viber", "first");
    await run("viber", "second");
    const noted = stored(archive.id, DIRECT).find((m) => m.id === "103")!;
    expect(noted.missingSince).not.toBeNull();

    await run("viber", "third");

    const after = stored(archive.id, DIRECT).find((m) => m.id === "103")!;
    expect(after.missingSince).toBe(noted.missingSince);
    expect(after.body).toEqual(noted.body);

    // The real message coming back is what clears the note
    writeViber("fourth", longChat());
    await run("viber", "fourth");
    expect(stored(archive.id, DIRECT).find((m) => m.id === "103")!.missingSince).toBeNull();
  });
});

describe("names the server answers to", () => {
  it("takes only real addresses for addresses", () => {
    for (const host of ["127.0.0.1", "192.168.1.20:4180", "[::1]", "[::1]:4180", "[fe80::1]:4180", "[2001:db8::1]"]) {
      expect(`${host}: ${isKnownHost(host, [])}`).toBe(`${host}: true`);
    }
    // Written to look like addresses, or like nothing at all
    for (const host of ["999.1.1.1", "1.2.3", "1.2.3.4.5", "[evil.example]", "[evil.example]:4180", "[]", "[::1]evil.example", "127.0.0.1.evil.example", "evil.example", ""]) {
      expect(`${host}: ${isKnownHost(host, [])}`).toBe(`${host}: false`);
    }
    expect(isKnownHost("localhost:4180", [])).toBe(true);
    expect(isKnownHost("evil.example", [" Evil.Example "])).toBe(true);
  });
});

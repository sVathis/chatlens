import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { rmSync } from "node:fs";
import { MAX_AVATAR_BYTES } from "../../src/model/chat";
import { listAvatars, pictureType, putAvatar, readAvatar } from "../avatars";
import { createHandler, WRITE_HEADER } from "../http";
import { listArchives, openLibrary, removeArchive, type Library } from "../library";
import { BEFORE_SEARCH_INDEX, TINY_PNG, skypeExport, store, tempDir } from "../testing/synthetic";

// Contact pictures kept by the server library. The pictures are made-up bytes with real
// file signatures; the keys are made-up IDs.

let dataDir: string;
let library: Library;

beforeEach(() => {
  dataDir = tempDir("avatars-data");
  library = openLibrary(dataDir);
});
afterEach(() => {
  library.close();
  rmSync(dataDir, { recursive: true, force: true });
});

const SKYPE_KEY = "8:live:.cid.synthetic-other";
const VIBER_KEY = "viber:tel:+10000000002";
const bytes = (...values: number[]) => Uint8Array.from(values);
const text = (value: string) => new TextEncoder().encode(value);
const JPEG = bytes(0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4);
const GIF = text("GIF89a-synthetic");
const WEBP = Uint8Array.from([...text("RIFF"), 0, 0, 0, 0, ...text("WEBPVP8 ")]);
const AVIF = Uint8Array.from([0, 0, 0, 0x1c, ...text("ftypavif"), 0, 0]);
const BMP = Uint8Array.from([...text("BM"), 1, 2, 3, 4]);
const SVG = text('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>');

const own = { [WRITE_HEADER]: "1" };
const url = (key: string) => `http://127.0.0.1/api/avatars/picture?key=${encodeURIComponent(key)}`;
const ask = async (input: string, init: RequestInit = {}) =>
  createHandler({ library })(new Request(input, init));
const put = (key: string, body: Uint8Array, headers: Record<string, string> = own) =>
  ask(url(key), { method: "PUT", headers: { "Content-Type": "image/png", ...headers }, body });
const get = (key: string, headers: Record<string, string> = {}) => ask(url(key), { headers });
const remove = (key: string, headers: Record<string, string> = own) =>
  ask(url(key), { method: "DELETE", headers });
const listed = async () =>
  ((await (await ask("http://127.0.0.1/api/avatars")).json()) as { key: string; mime: string; size: number }[]);

describe("telling a picture from its bytes", () => {
  it("knows the kinds a browser shows as a picture", () => {
    expect(pictureType(TINY_PNG)).toBe("image/png");
    expect(pictureType(JPEG)).toBe("image/jpeg");
    expect(pictureType(GIF)).toBe("image/gif");
    expect(pictureType(text("GIF87a"))).toBe("image/gif");
    expect(pictureType(WEBP)).toBe("image/webp");
    expect(pictureType(AVIF)).toBe("image/avif");
    expect(pictureType(BMP)).toBe("image/bmp");
  });

  it("takes nothing else for one, whatever it claims to be", () => {
    for (const not of [SVG, text("<!doctype html><script>alert(1)</script>"), text("not really a picture"), text("RIFF....WAVE"), bytes(), bytes(0x89, 0x50)]) {
      expect(pictureType(not)).toBeNull();
    }
  });
});

describe("contact pictures over the API", () => {
  it("stores a picture, lists it, serves it back byte for byte, and removes it", async () => {
    expect(await listed()).toEqual([]);

    const stored = await put(SKYPE_KEY, TINY_PNG);
    expect(stored.status).toBe(200);
    expect(await stored.json()).toMatchObject({ key: SKYPE_KEY, mime: "image/png", size: TINY_PNG.length });
    expect((await listed()).map((p) => [p.key, p.mime, p.size])).toEqual([[SKYPE_KEY, "image/png", TINY_PNG.length]]);

    const served = await get(SKYPE_KEY);
    expect(served.status).toBe(200);
    expect(served.headers.get("Content-Type")).toBe("image/png");
    expect(served.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(served.headers.get("Content-Security-Policy")).toContain("sandbox");
    expect(new Uint8Array(await served.arrayBuffer())).toEqual(TINY_PNG);

    expect((await remove(SKYPE_KEY)).status).toBe(200);
    expect((await get(SKYPE_KEY)).status).toBe(404);
    expect(await listed()).toEqual([]);
    // Removing what isn't there is no error
    expect((await remove(SKYPE_KEY)).status).toBe(200);
  });

  it("keeps pictures apart by key, whatever is in the key", async () => {
    const keys = [SKYPE_KEY, VIBER_KEY, "viber:account:%2B10000000001:chat:20", "19:synthetic.group_01@thread.skype", "a key with spaces & ? # /"];
    const pictures = [TINY_PNG, JPEG, GIF, WEBP, BMP];
    for (const [i, key] of keys.entries()) expect((await put(key, pictures[i])).status).toBe(200);

    for (const [i, key] of keys.entries()) {
      expect(new Uint8Array(await (await get(key)).arrayBuffer())).toEqual(pictures[i]);
    }
    expect((await listed()).map((p) => p.key).sort()).toEqual([...keys].sort());
  });

  it("puts a new picture in place of the old one", async () => {
    await put(SKYPE_KEY, TINY_PNG);
    const first = await get(SKYPE_KEY);
    await Bun.sleep(5);
    await put(SKYPE_KEY, JPEG);

    const second = await get(SKYPE_KEY);
    expect(second.headers.get("Content-Type")).toBe("image/jpeg");
    expect(new Uint8Array(await second.arrayBuffer())).toEqual(JPEG);
    expect(await listed()).toHaveLength(1);
    // A browser that kept the old one is told it has changed
    expect((await get(SKYPE_KEY, { "If-None-Match": first.headers.get("ETag")! })).status).toBe(200);
    expect((await get(SKYPE_KEY, { "If-None-Match": second.headers.get("ETag")! })).status).toBe(304);
  });

  it("says what a picture is from its bytes, not from what it was sent as", async () => {
    await put(SKYPE_KEY, JPEG, { ...own, "Content-Type": "text/html" });
    expect((await get(SKYPE_KEY)).headers.get("Content-Type")).toBe("image/jpeg");
  });

  it("keeps nothing that isn't a picture", async () => {
    for (const [body, type] of [
      [SVG, "image/svg+xml"],
      [text("<!doctype html><script>alert(1)</script>"), "image/png"],
      [text("not really a picture"), "image/jpeg"],
    ] as const) {
      const response = await put(SKYPE_KEY, body, { ...own, "Content-Type": type });
      expect(response.status).toBe(415);
      expect(((await response.json()) as { error: string }).error).toContain("isn't a picture");
    }
    expect((await put(SKYPE_KEY, bytes())).status).toBe(400);
    expect(await listed()).toEqual([]);
  });

  it("keeps no picture over the size limit, and takes one at it", async () => {
    const atLimit = new Uint8Array(MAX_AVATAR_BYTES);
    atLimit.set(TINY_PNG);
    const over = new Uint8Array(MAX_AVATAR_BYTES + 1);
    over.set(TINY_PNG);

    expect((await put(SKYPE_KEY, atLimit)).status).toBe(200);
    expect((await put(VIBER_KEY, over)).status).toBe(413);
    // Said to be too large: refused without being read
    expect((await put(VIBER_KEY, TINY_PNG, { ...own, "Content-Length": String(MAX_AVATAR_BYTES + 1) })).status).toBe(413);
    expect((await listed()).map((p) => p.key)).toEqual([SKYPE_KEY]);
  });

  it("never keeps a picture under a key that is only good for one page", async () => {
    const sessionKey = "session:viber:synthetic:contact:2";

    const response = await put(sessionKey, TINY_PNG);

    expect(response.status).toBe(400);
    expect(await listed()).toEqual([]);
    expect((await get(sessionKey)).status).toBe(404);
    expect((await remove(sessionKey)).status).toBe(400);
    // Nor under no key, or an absurd one
    expect((await ask("http://127.0.0.1/api/avatars/picture", { method: "PUT", headers: own, body: TINY_PNG })).status).toBe(400);
    expect((await put("", TINY_PNG)).status).toBe(400);
    expect((await put("k".repeat(513), TINY_PNG)).status).toBe(400);
    expect(putAvatar(library, sessionKey, TINY_PNG)).toEqual({ refused: "key" });
  });

  it("changes nothing for a request that isn't the app's own", async () => {
    await put(SKYPE_KEY, TINY_PNG);

    const attempts = [
      await put(VIBER_KEY, JPEG, {}),
      await put(SKYPE_KEY, JPEG, { ...own, Origin: "http://evil.example" }),
      await remove(SKYPE_KEY, {}),
      await remove(SKYPE_KEY, { ...own, Origin: "http://evil.example" }),
      await ask(url(SKYPE_KEY), { method: "POST", headers: own, body: JPEG }),
    ];

    expect(attempts.map((response) => response.status)).toEqual([403, 403, 403, 403, 405]);
    expect((await listed()).map((p) => [p.key, p.mime])).toEqual([[SKYPE_KEY, "image/png"]]);
    // And a name the server doesn't go by gets nothing at all
    expect((await ask(url(SKYPE_KEY), { headers: { Host: "evil.example" } })).status).toBe(403);
  });

  it("answers 404 for a picture that isn't there, and for paths it doesn't know", async () => {
    expect((await get("8:nobody")).status).toBe(404);
    expect((await ask("http://127.0.0.1/api/avatars/picture")).status).toBe(404);
    expect((await ask("http://127.0.0.1/api/avatars/other")).status).toBe(404);
    expect((await ask("http://127.0.0.1/api/avatars/picture/more")).status).toBe(404);
  });
});

describe("telling a browser whether the picture it has is still the one", () => {
  it("goes by the picture itself: two of the same size, stored one right after the other, differ", async () => {
    // The same length, and no time between them to tell them apart by
    const first = Uint8Array.from([...TINY_PNG.slice(0, 8), 1, 1, 1, 1]);
    const second = Uint8Array.from([...TINY_PNG.slice(0, 8), 2, 2, 2, 2]);
    library.db.query("INSERT INTO avatars (key, mime, bytes, updated_at) VALUES (?, 'image/png', ?, '2026-01-01T00:00:00.000Z')").run(SKYPE_KEY, first);
    const before = (await get(SKYPE_KEY)).headers.get("ETag")!;
    library.db.query("UPDATE avatars SET bytes = ? WHERE key = ?").run(second, SKYPE_KEY);

    const after = await get(SKYPE_KEY, { "If-None-Match": before });

    // Not "unchanged": the browser is given the new picture
    expect(after.status).toBe(200);
    expect(new Uint8Array(await after.arrayBuffer())).toEqual(second);
    expect(after.headers.get("ETag")).not.toBe(before);
    expect((await get(SKYPE_KEY, { "If-None-Match": after.headers.get("ETag")! })).status).toBe(304);
  });

  it("says a picture put back is the same picture", async () => {
    await put(SKYPE_KEY, TINY_PNG);
    const original = (await get(SKYPE_KEY)).headers.get("ETag")!;
    await put(SKYPE_KEY, JPEG);
    await put(SKYPE_KEY, TINY_PNG);

    expect((await get(SKYPE_KEY)).headers.get("ETag")).toBe(original);
    // And the same picture under two keys is one picture
    await put(VIBER_KEY, TINY_PNG);
    expect((await get(VIBER_KEY)).headers.get("ETag")).toBe(original);
  });
});

describe("a picture that arrives without saying how large it is", () => {
  /** A request body sent in pieces, with no Content-Length, that counts how much of it was taken. */
  function pieces(total: number, size = 256 * 1024) {
    const sent = { bytes: 0, cancelled: false };
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent.bytes >= total) return controller.close();
        const piece = new Uint8Array(Math.min(size, total - sent.bytes));
        if (sent.bytes === 0) piece.set(TINY_PNG);
        sent.bytes += piece.length;
        controller.enqueue(piece);
      },
      cancel() {
        sent.cancelled = true;
      },
      // Nothing is made ready ahead: a piece exists only once whoever reads asks for it
    }, { highWaterMark: 0 });
    return { body, sent };
  }
  const send = (key: string, body: ReadableStream<Uint8Array>) =>
    ask(url(key), { method: "PUT", headers: own, body, duplex: "half" } as RequestInit);

  it("is read no further than the limit, and not kept", async () => {
    const { body, sent } = pieces(MAX_AVATAR_BYTES * 4);

    const response = await send(SKYPE_KEY, body);

    expect(response.status).toBe(413);
    expect(await listed()).toEqual([]);
    // The rest was never asked for
    expect(sent.cancelled).toBe(true);
    expect(sent.bytes).toBeLessThan(MAX_AVATAR_BYTES * 2);
  });

  it("is kept when it turns out to be within the limit", async () => {
    const { body } = pieces(MAX_AVATAR_BYTES);

    expect((await send(SKYPE_KEY, body)).status).toBe(200);
    expect((await listed()).map((p) => p.size)).toEqual([MAX_AVATAR_BYTES]);
    const { body: small } = pieces(TINY_PNG.length);
    expect((await send(VIBER_KEY, small)).status).toBe(200);
    expect(new Uint8Array(await (await get(VIBER_KEY)).arrayBuffer())).toEqual(TINY_PNG);
  });

  it("is not read at all under a key nothing may be stored under", async () => {
    for (const key of ["session:viber:synthetic:contact:2", "", "k".repeat(513)]) {
      const { body, sent } = pieces(MAX_AVATAR_BYTES * 4);
      expect((await send(key, body)).status).toBe(400);
      expect(sent.bytes).toBe(0);
    }
    expect(await listed()).toEqual([]);
  });
});

describe("a library from before pictures were kept on the server", () => {
  it("gains the pictures table and keeps every archive as it was", async () => {
    const { id } = await store(library, skypeExport(30), "Skype");
    const conversations = library.db.query("SELECT * FROM conversations ORDER BY archive_id, id").all();
    const messages = library.db.query("SELECT * FROM messages ORDER BY archive_id, conversation_id, position").all();
    const imports = library.db.query("SELECT * FROM imports").all();
    // As the schema before this one left it: no pictures table, the version before
    library.db.exec(`${BEFORE_SEARCH_INDEX} DROP TABLE avatars; PRAGMA user_version = 2;`);
    library.close();

    library = openLibrary(dataDir);

    expect((library.db.query("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(6);
    expect(listArchives(library).map((archive) => archive.id)).toEqual([id]);
    expect(library.db.query("SELECT * FROM conversations ORDER BY archive_id, id").all()).toEqual(conversations);
    expect(library.db.query("SELECT * FROM messages ORDER BY archive_id, conversation_id, position").all()).toEqual(messages);
    expect(library.db.query("SELECT * FROM imports").all()).toEqual(imports);
    // And pictures can be kept from here on
    expect(await listed()).toEqual([]);
    expect((await put(SKYPE_KEY, TINY_PNG)).status).toBe(200);
    expect(listAvatars(library).map((p) => p.key)).toEqual([SKYPE_KEY]);
  });

  it("is left alone when it is opened a second time", async () => {
    await put(SKYPE_KEY, TINY_PNG);
    library.close();
    library = openLibrary(dataDir);
    library.close();

    library = openLibrary(dataDir);

    expect(readAvatar(library, SKYPE_KEY)!.bytes).toEqual(TINY_PNG);
  });
});

describe("contact pictures and the library", () => {
  it("are still there when the library is opened again", async () => {
    await put(SKYPE_KEY, TINY_PNG);
    await put(VIBER_KEY, JPEG);
    library.close();

    library = openLibrary(dataDir);

    expect(listAvatars(library).map((p) => p.key).sort()).toEqual([SKYPE_KEY, VIBER_KEY].sort());
    expect(readAvatar(library, SKYPE_KEY)!.bytes).toEqual(TINY_PNG);
  });

  it("stay when an archive is removed: a person can be in several", async () => {
    const first = await store(library, skypeExport(10), "First");
    const second = await store(library, skypeExport(10), "Second");
    await put(SKYPE_KEY, TINY_PNG);

    removeArchive(library, Number(first.id));
    removeArchive(library, Number(second.id));

    expect(listArchives(library)).toEqual([]);
    expect(new Uint8Array(await (await get(SKYPE_KEY)).arrayBuffer())).toEqual(TINY_PNG);
  });

  it("are not part of what the library says about its archives", async () => {
    await store(library, skypeExport(10), "First");
    await put(SKYPE_KEY, TINY_PNG);

    const overview = await (await ask("http://127.0.0.1/api/library")).text();
    const archives = await (await ask("http://127.0.0.1/api/archives")).text();

    expect(overview).not.toContain("avatars");
    expect(archives).not.toContain("image/png");
  });
});

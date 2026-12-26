import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { CONVERSATION_ID, OWNER_ID } from "../../src/__tests__/fixtures/syntheticExport";
import type { ChatExport } from "../../src/model/chat";
import { openDatabase } from "../db";
import { createHandler, HEALTH } from "../http";
import {
  findMedia,
  listArchives,
  openLibrary,
  readArchive,
  readConversationJson,
  storeArchive,
  type Library,
} from "../library";
import {
  BEFORE_SEARCH_INDEX,
  SKYPE_MEDIA_ID,
  TINY_PNG,
  skypeExport,
  skypeMediaFiles,
  store,
  tempDir,
  viberExport,
  writeSourceFiles,
} from "../testing/synthetic";

let dataDir: string;
let sourceDir: string;
let library: Library;

beforeEach(() => {
  dataDir = tempDir("data");
  sourceDir = tempDir("source");
  library = openLibrary(dataDir);
});
afterEach(() => {
  library.close();
  rmSync(dataDir, { recursive: true, force: true });
  rmSync(sourceDir, { recursive: true, force: true });
});

/** Every file under a folder with its size, time and bytes: what "untouched" means. */
function snapshot(dir: string): Record<string, string> {
  const seen: Record<string, string> = {};
  const walk = (folder: string) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) walk(path);
      else {
        const stat = statSync(path);
        seen[relative(dir, path)] =
          `${stat.size}:${stat.mtimeMs}:${readFileSync(path).toString("base64")}`;
      }
    }
  };
  walk(dir);
  return seen;
}

// A read is answered at once; only a request that changes the library takes its time
const get = (path: string, headers: Record<string, string> = {}) =>
  createHandler({ library })(new Request(`http://127.0.0.1${path}`, { headers })) as Response;

describe("the database", () => {
  it("is created in the data folder and opens again as it was left", async () => {
    const { id } = await store(library, skypeExport(20), "Skype");
    library.close();

    expect(existsSync(join(dataDir, "chatlens.db"))).toBe(true);
    library = openLibrary(dataDir);
    expect(listArchives(library).map((a) => a.id)).toEqual([id]);
  });

  it("refuses a database written by a newer ChatLens", async () => {
    library.db.exec("PRAGMA user_version = 999");

    expect(() => openDatabase(dataDir)).toThrow(/newer ChatLens/);
  });
});

describe("a library whose list lines were kept by an earlier ChatLens", () => {
  // The sample's direct chat, ending at the message the exporter could not read
  const endingInUnreadNotice = (): ChatExport => {
    const data = viberExport();
    const chat = data.conversations.find((c) => c.id === "viber:10")!;
    chat.messages = chat.messages.slice(chat.messages.findIndex((m) => m.id === "115"));
    return data;
  };
  const previews = (id: string) =>
    Object.fromEntries(readArchive(library, Number(id))!.conversations.map((c) => [c.id, c.preview]));

  it("no longer shows the exporter's placeholder for a chat that hasn't been opened", async () => {
    const { id } = await store(library, endingInUnreadNotice(), "Viber");
    const now = previews(id);
    expect(now["viber:10"]).toBe("Call or notice");
    // As the version before kept it: the placeholder as the line, the schema before this one
    library.db.exec(
      `${BEFORE_SEARCH_INDEX} UPDATE conversations SET preview = '[system message]' WHERE id = 'viber:10'; PRAGMA user_version = 3;`,
    );
    const messages = library.db.query("SELECT * FROM messages ORDER BY archive_id, conversation_id, position").all();
    const imports = library.db.query("SELECT * FROM imports").all();
    library.close();

    library = openLibrary(dataDir);

    expect((library.db.query("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(5);
    // Every line is as a new import words it, before any conversation is read
    expect(previews(id)).toEqual(now);
    // The messages, the placeholder in them included, and the import log are as they were
    expect(library.db.query("SELECT * FROM messages ORDER BY archive_id, conversation_id, position").all()).toEqual(messages);
    expect(JSON.stringify(messages)).toContain("[system message]");
    expect(library.db.query("SELECT * FROM imports").all()).toEqual(imports);
  });

  it("leaves alone a line that only reads like the placeholder", async () => {
    // Someone typed it, in Viber and in Skype: their words stay
    const typed = viberExport();
    const group = typed.conversations.find((c) => c.id === "viber:20")!;
    (group.messages[0] as unknown as { kind: string; text: string }).kind = "text";
    (group.messages[0] as unknown as { kind: string; text: string }).text = "[system message]";
    const viber = await store(library, typed, "Viber");
    const skype = await store(library, skypeExport(5), "Skype");
    expect(previews(viber.id)["viber:20"]).toBe("[system message]");
    library.db.exec("UPDATE conversations SET preview = '[system message]' WHERE archive_id = " + skype.id);
    library.db.exec(`${BEFORE_SEARCH_INDEX} PRAGMA user_version = 3`);
    library.close();

    library = openLibrary(dataDir);

    expect(previews(viber.id)["viber:20"]).toBe("[system message]");
    expect(new Set(Object.values(previews(skype.id)))).toEqual(new Set(["[system message]"]));
  });
});

describe("storing and reading an archive", () => {
  it("gives back what the export says, without the messages", async () => {
    const data = skypeExport(50);
    const stored = await store(library, data, "Skype · synthetic");

    expect(stored).toEqual({
      id: stored.id,
      source: "skype",
      ownerId: OWNER_ID,
      exportedAt: data.exportedAt,
      label: "Skype · synthetic",
    });
    expect(stored.id.startsWith("memory:")).toBe(false);

    const read = readArchive(library, Number(stored.id))!;
    expect(read.archive).toEqual(stored);
    expect(read.conversations.map((c) => c.id)).toEqual(data.conversations.map((c) => c.id));
    for (const [index, summary] of read.conversations.entries()) {
      const conversation = data.conversations[index];
      expect(summary).not.toHaveProperty("messages");
      expect(summary).not.toHaveProperty("reactions");
      expect(summary.title).toBe(conversation.title);
      expect(summary.kind).toBe(conversation.kind);
      expect(summary.lastActivity).toBe(conversation.lastActivity);
      expect(summary.messageCount).toBe(conversation.messages.length);
    }
    expect(read.conversations.find((c) => c.id === CONVERSATION_ID)!.preview).not.toBe("");
    expect(read.mediaKeys).toEqual([]);
  });

  it("keeps people, kinds, contacts and picture keys of a Viber export", async () => {
    const data = viberExport();
    const { id } = await store(library, data, "Viber");
    const read = readArchive(library, Number(id))!;

    expect(read.people).toEqual(JSON.parse(JSON.stringify(data.people)));
    for (const conversation of data.conversations) {
      const summary = read.conversations.find((c) => c.id === conversation.id)!;
      expect(summary.contactId).toBe(conversation.contactId);
      expect(summary.avatarKey).toBe(conversation.avatarKey);
      expect(summary.memberCount).toBe(conversation.memberCount);
      expect(summary.emojiOnly).toBe(conversation.emojiOnly);
    }
  });

  it("returns a conversation's messages unchanged, newest first, with its reactions", async () => {
    const data = skypeExport(50);
    const reactions = { [data.conversations[1].messages[0].id]: [{ emoji: "👍", count: 2 }] };
    const withReactions: ChatExport = {
      ...data,
      conversations: data.conversations.map((c, i) => (i === 1 ? { ...c, reactions } : c)),
    };
    const { id } = await store(library, withReactions, "Skype");

    for (const conversation of withReactions.conversations) {
      const read = JSON.parse(readConversationJson(library, Number(id), conversation.id)!);
      // IDs and order are what deep links and the viewer rely on
      expect(read.messages).toEqual(JSON.parse(JSON.stringify(conversation.messages)));
      expect(read.reactions).toEqual(conversation.reactions);
    }
    expect(readConversationJson(library, Number(id), "8:nobody")).toBeNull();
    expect(readConversationJson(library, 999, CONVERSATION_ID)).toBeNull();
  });

  it("keeps archives apart, and finds the ones that have a conversation", async () => {
    const skype = await store(library, skypeExport(20), "Skype");
    const viber = await store(library, viberExport(), "Viber");
    const again = await store(library, skypeExport(20), "Skype again");

    expect(listArchives(library).map((a) => a.id).sort()).toEqual([skype.id, viber.id, again.id].sort());
    expect(listArchives(library, CONVERSATION_ID).map((a) => a.id).sort()).toEqual(
      [skype.id, again.id].sort(),
    );
    expect(listArchives(library, "viber:10").map((a) => a.id)).toEqual([viber.id]);
    expect(listArchives(library, "8:nobody")).toEqual([]);
  });
});

describe("two exports of the same account", () => {
  /** The export with one message of the main conversation left out, as a later one may be. */
  function without(data: ChatExport, messageId: string): ChatExport {
    return {
      ...data,
      conversations: data.conversations.map((c) =>
        c.id === CONVERSATION_ID ? { ...c, messages: c.messages.filter((m) => m.id !== messageId) } : c,
      ),
    };
  }

  it("are told apart by the messages they have, not only by their conversations", async () => {
    const data = skypeExport(60);
    const messages = data.conversations.find((c) => c.id === CONVERSATION_ID)!.messages;
    const onlyInOlder = messages[20].id;
    const inBoth = messages[5].id;
    const older = await store(library, data, "Older");
    const newer = await store(library, without(data, onlyInOlder), "Newer");

    // Both have the conversation, the newer one first
    expect(listArchives(library, CONVERSATION_ID).map((a) => a.id)).toEqual([newer.id, older.id]);
    expect(listArchives(library, CONVERSATION_ID, onlyInOlder).map((a) => a.id)).toEqual([older.id]);
    expect(listArchives(library, CONVERSATION_ID, inBoth).map((a) => a.id)).toEqual([newer.id, older.id]);
    expect(listArchives(library, CONVERSATION_ID, "no-such-message")).toEqual([]);
    // A message counts only in the conversation asked about
    expect(listArchives(library, "8:nobody", inBoth)).toEqual([]);

    const ask = (query: string) => get(`/api/archives?${query}`).json() as Promise<{ id: string }[]>;
    const conversation = `conversation=${encodeURIComponent(CONVERSATION_ID)}`;
    expect((await ask(`${conversation}&message=${onlyInOlder}`)).map((a) => a.id)).toEqual([older.id]);
    expect((await ask(conversation)).map((a) => a.id)).toEqual([newer.id, older.id]);
    // Without a conversation a message says nothing: every archive is listed
    expect(await ask(`message=${onlyInOlder}`)).toHaveLength(2);
  });

  it("each keep their own copy of a conversation", async () => {
    const data = skypeExport(60);
    const dropped = data.conversations.find((c) => c.id === CONVERSATION_ID)!.messages[20].id;
    const older = await store(library, data, "Older");
    const newer = await store(library, without(data, dropped), "Newer");

    const idsIn = (archiveId: string) =>
      (JSON.parse(readConversationJson(library, Number(archiveId), CONVERSATION_ID)!).messages as { id: string }[]).map(
        (m) => m.id,
      );
    expect(idsIn(older.id)).toContain(dropped);
    expect(idsIn(newer.id)).not.toContain(dropped);
    expect(idsIn(older.id)).toHaveLength(idsIn(newer.id).length + 1);
  });
});

describe("media", () => {
  it("never removes a media folder it didn't make, when storing fails", async () => {
    const first = await store(library, skypeExport(5), "First");
    // A folder already sits where the next archive's media would go: left by an
    // interrupted run, or restored from a backup
    const [taken] = writeSourceFiles(join(dataDir, "media", String(Number(first.id) + 1)), {
      "sentinel.txt": "not this archive's",
    });
    const media = writeSourceFiles(sourceDir, { "a.png": TINY_PNG });

    await expect(store(library, skypeExport(5), "Second", media)).rejects.toThrow();

    expect(readFileSync(taken.file, "utf8")).toBe("not this archive's");
    expect(readdirSync(join(dataDir, "media", String(Number(first.id) + 1)))).toEqual(["sentinel.txt"]);
    expect(listArchives(library)).toEqual([first]);
  });

  it("removes the media folder it did make, when storing fails after making it", async () => {
    const first = await store(library, skypeExport(5), "First");
    const [good] = writeSourceFiles(sourceDir, { "a.png": TINY_PNG });

    await expect(
      store(library, skypeExport(5), "Second", [good, { key: "b.png", file: join(sourceDir, "missing.png") }]),
    ).rejects.toThrow();

    expect(existsSync(join(dataDir, "media", String(Number(first.id) + 1)))).toBe(false);
  });

  it("is copied into the library, and the source folder is left exactly as it was", async () => {
    const media = writeSourceFiles(sourceDir, {
      ...skypeMediaFiles(),
      "media/Alice Example/photo one.jpg": TINY_PNG,
    });
    const before = snapshot(sourceDir);

    const { id } = await store(library, skypeExport(20), "Skype", media);

    expect(snapshot(sourceDir)).toEqual(before);
    const read = readArchive(library, Number(id))!;
    expect(read.mediaKeys).toEqual(media.map((m) => m.key).sort());
    for (const { key, file } of media) {
      const stored = findMedia(library, Number(id), key)!;
      expect(stored.file.startsWith(join(dataDir, "media", id))).toBe(true);
      expect(readFileSync(stored.file)).toEqual(readFileSync(file));
      expect(stored.size).toBe(statSync(file).size);
    }
  });

  it("never lets a key from an export choose where a file goes", async () => {
    const [{ file }] = writeSourceFiles(sourceDir, { "evil.png": TINY_PNG });
    const keys = ["../../escape.png", "/etc/passwd", "media/../../up.png", "a\\..\\b.png", "x.php/../y"];

    const { id } = await store(library, skypeExport(5), "Skype", keys.map((key) => ({ key, file })));

    const archiveDir = join(dataDir, "media", id);
    // Beside the file that says the folder is the library's own
    const stored = readdirSync(archiveDir).filter((name) => name !== ".chatlens-media");
    expect(stored).toHaveLength(keys.length);
    for (const name of stored) expect(name).toMatch(/^[0-9a-z]{6}(\.[a-z0-9]{1,8})?$/);
    // Nothing was written anywhere else
    expect(readdirSync(join(dataDir, "media"))).toEqual([id]);
    expect(readdirSync(dataDir).filter((n) => n !== "media" && !n.startsWith("chatlens.db"))).toEqual([]);
    for (const key of keys) expect(findMedia(library, Number(id), key)!.file.startsWith(archiveDir)).toBe(true);
    // A key that was never stored finds nothing, whatever it looks like
    expect(findMedia(library, Number(id), "../../chatlens.db")).toBeNull();
  });

  it("stays in the media folder even if the database is tampered with", async () => {
    const [{ file }] = writeSourceFiles(sourceDir, { "a.png": TINY_PNG });
    const { id } = await store(library, skypeExport(5), "Skype", [{ key: "a.png", file }]);
    library.db.query("UPDATE media SET path = '../chatlens.db'").run();

    expect(findMedia(library, Number(id), "a.png")).toBeNull();
  });

  it("leaves the database and the media folder as they were when storing fails", async () => {
    const kept = await store(library, skypeExport(20), "Kept");
    const [good] = writeSourceFiles(sourceDir, { "a.png": TINY_PNG });
    const beforeMedia = readdirSync(join(dataDir, "media"));

    await expect(
      store(library, skypeExport(20), "Broken", [good, { key: "b.png", file: join(sourceDir, "missing.png") }]),
    ).rejects.toThrow();

    expect(listArchives(library)).toEqual([kept]);
    expect(readdirSync(join(dataDir, "media"))).toEqual(beforeMedia);
    for (const table of ["conversations", "messages", "media", "people"]) {
      const { n } = library.db
        .query(`SELECT count(*) AS n FROM ${table} WHERE archive_id != ?`)
        .get(Number(kept.id)) as { n: number };
      expect(n).toBe(0);
    }
  });

  it("rolls back when the export itself is wrong (the same message twice)", async () => {
    const data = skypeExport(5);
    const [first] = data.conversations[1].messages;
    const broken: ChatExport = {
      ...data,
      conversations: [{ ...data.conversations[1], messages: [first, first] }],
    };

    await expect(storeArchive(library, { data: broken, label: "Broken", preview: () => "" })).rejects.toThrow();
    expect(listArchives(library)).toEqual([]);
  });
});

describe("the read API", () => {
  it("says it is a ChatLens server", async () => {
    const response = get("/api/health");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(HEALTH);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
  });

  it("lists archives, opens one and reads a conversation", async () => {
    const data = skypeExport(40);
    const stored = await store(library, data, "Skype");
    await store(library, viberExport(), "Viber");

    const listed = await get("/api/archives").json();
    expect(listed).toHaveLength(2);
    expect(await get(`/api/archives?conversation=${encodeURIComponent(CONVERSATION_ID)}`).json()).toEqual([
      stored,
    ]);

    const opened = await get(`/api/archives/${stored.id}`).json();
    expect(opened.archive).toEqual(stored);
    expect(opened.conversations).toHaveLength(data.conversations.length);

    const conversation = await get(
      `/api/archives/${stored.id}/conversation?id=${encodeURIComponent(CONVERSATION_ID)}`,
    ).json();
    expect(conversation.messages.map((m: { id: string }) => m.id)).toEqual(
      data.conversations.find((c) => c.id === CONVERSATION_ID)!.messages.map((m) => m.id),
    );
  });

  it("answers 404 for what isn't there, and never for a path it made up from the request", async () => {
    const { id } = await store(library, skypeExport(5), "Skype");
    const missing = [
      "/api/nothing",
      "/api/archives/999",
      "/api/archives/abc",
      "/api/archives/0",
      `/api/archives/${id}/conversation`,
      `/api/archives/${id}/conversation?id=8:nobody`,
      `/api/archives/${id}/media`,
      `/api/archives/${id}/media?key=${encodeURIComponent("../../chatlens.db")}`,
      `/api/archives/${id}/media?key=${encodeURIComponent("../chatlens.db")}`,
      `/api/archives/${id}/../../etc/passwd`,
    ];
    for (const path of missing) expect(get(path).status).toBe(404);
  });

  it("changes nothing for a request that isn't the app's own", async () => {
    const { id } = await store(library, skypeExport(5), "Skype");
    const handler = createHandler({ library });
    for (const method of ["POST", "PUT", "DELETE", "PATCH"]) {
      const response = await handler(new Request(`http://127.0.0.1/api/archives/${id}`, { method }));
      expect(response.status).toBe(403);
    }
    // Outside the API nothing but reading is known
    expect((await handler(new Request("http://127.0.0.1/", { method: "POST" }))).status).toBe(405);
    expect(listArchives(library).map((a) => a.id)).toEqual([id]);
  });

  it("serves a media file by key, whole or in part, as a type that can't run", async () => {
    const media = writeSourceFiles(sourceDir, {
      ...skypeMediaFiles(),
      "media/Alice Example/page.html": "<script>alert(1)</script>",
      "media/Alice Example/drawing.svg": "<svg xmlns='http://www.w3.org/2000/svg'/>",
    });
    const { id } = await store(library, skypeExport(5), "Skype", media);
    const url = (key: string) => `/api/archives/${id}/media?key=${encodeURIComponent(key)}`;
    const picture = `${SKYPE_MEDIA_ID}.1.png`;

    const whole = get(url(picture));
    expect(whole.status).toBe(200);
    expect(whole.headers.get("Content-Type")).toBe("image/png");
    expect(whole.headers.get("Content-Disposition")).toBe("inline");
    expect(whole.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(whole.headers.get("Accept-Ranges")).toBe("bytes");
    expect(new Uint8Array(await whole.arrayBuffer())).toEqual(TINY_PNG);

    const part = get(url(picture), { Range: "bytes=1-3" });
    expect(part.status).toBe(206);
    expect(part.headers.get("Content-Range")).toBe(`bytes 1-3/${TINY_PNG.length}`);
    expect(new Uint8Array(await part.arrayBuffer())).toEqual(TINY_PNG.slice(1, 4));

    const tail = get(url(picture), { Range: "bytes=-4" });
    expect(new Uint8Array(await tail.arrayBuffer())).toEqual(TINY_PNG.slice(-4));
    expect(get(url(picture), { Range: `bytes=${TINY_PNG.length}-` }).status).toBe(416);

    // Unchanged since the browser last asked
    expect(get(url(picture), { "If-None-Match": whole.headers.get("ETag")! }).status).toBe(304);

    for (const key of ["media/Alice Example/page.html", "media/Alice Example/drawing.svg"]) {
      const active = get(url(key));
      expect(active.status).toBe(200);
      expect(active.headers.get("Content-Type")).toBe("application/octet-stream");
      expect(active.headers.get("Content-Disposition")).toBe("attachment");
      expect(active.headers.get("Content-Security-Policy")).toContain("sandbox");
    }

    const metadata = get(url(`${SKYPE_MEDIA_ID}.json`));
    expect((await metadata.json()).filename).toBe("synthetic.png");
  });

  it("gives one archive's media only under that archive", async () => {
    const media = writeSourceFiles(sourceDir, skypeMediaFiles());
    const first = await store(library, skypeExport(5), "First", media);
    const second = await store(library, skypeExport(5), "Second");
    const key = encodeURIComponent(`${SKYPE_MEDIA_ID}.1.png`);

    expect(get(`/api/archives/${first.id}/media?key=${key}`).status).toBe(200);
    expect(get(`/api/archives/${second.id}/media?key=${key}`).status).toBe(404);
  });
});

describe("serving the built app", () => {
  it("serves its files, the index for any other path, and nothing outside its folder", async () => {
    const staticDir = tempDir("static");
    writeSourceFiles(staticDir, { "index.html": "<!doctype html>app", "assets/app.js": "console.log(1)" });
    writeSourceFiles(sourceDir, { "secret.txt": "secret" });
    const handler = createHandler({ library, staticDir });
    const fetchPath = (path: string) => handler(new Request(`http://127.0.0.1${path}`)) as Response;

    try {
      expect(await fetchPath("/assets/app.js").text()).toBe("console.log(1)");
      expect(await fetchPath("/").text()).toBe("<!doctype html>app");
      expect(await fetchPath("/some/page").text()).toBe("<!doctype html>app");
      for (const path of ["/..%2f..%2fsecret.txt", "/%2e%2e/secret.txt", "/assets/..%2f..%2f..%2fetc%2fpasswd"]) {
        expect(await fetchPath(path).text()).toBe("<!doctype html>app");
      }
      // The API is never answered with the app's page
      expect(fetchPath("/api/nothing").status).toBe(404);
    } finally {
      rmSync(staticDir, { recursive: true, force: true });
    }
  });

  it("serves over a real socket, ranges included", async () => {
    const media = writeSourceFiles(sourceDir, skypeMediaFiles());
    const { id } = await store(library, skypeExport(5), "Skype", media);
    const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: createHandler({ library }) });
    const base = `http://127.0.0.1:${server.port}`;

    try {
      expect(await (await fetch(`${base}/api/health`)).json()).toEqual(HEALTH);
      const url = `${base}/api/archives/${id}/media?key=${encodeURIComponent(`${SKYPE_MEDIA_ID}.1.png`)}`;
      const part = await fetch(url, { headers: { Range: "bytes=2-5" } });
      expect(part.status).toBe(206);
      expect(part.headers.get("Content-Range")).toBe(`bytes 2-5/${TINY_PNG.length}`);
      expect(new Uint8Array(await part.arrayBuffer())).toEqual(TINY_PNG.slice(2, 6));
      const whole = await fetch(url);
      expect(new Uint8Array(await whole.arrayBuffer())).toEqual(TINY_PNG);
    } finally {
      server.stop(true);
    }
  });
});

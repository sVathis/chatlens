import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  CONVERSATION_ID,
  GROUP_CONVERSATION_ID,
  OTHER_ID,
  OWNER_ID,
  messageIdFor,
} from "../../src/__tests__/fixtures/syntheticExport";
import viberSample from "../../src/__tests__/fixtures/viberSample.json";
import type { ChatExport } from "../../src/model/chat";
import type { Message } from "../../src/sources/skype/types";
import { viberSource } from "../../src/sources/viber";
import { createHandler } from "../http";
import { runImport } from "../importer";
import { openLibrary, removeArchive, type Library } from "../library";
import {
  indexPending,
  listPeople,
  searchMessages,
  searchTerms,
  type PersonFound,
  type SearchResult,
} from "../search";
import { skypeExport, store, tempDir, viberExport } from "../testing/synthetic";

// Searching a temporary library. Every message here is made up: the viewer's synthetic
// Skype export, the Viber exporter's own sample, and a few lines written for these tests.

let dataDir: string;
let sourceDir: string;
let library: Library;

beforeEach(() => {
  dataDir = tempDir("search-data");
  sourceDir = tempDir("search-source");
  library = openLibrary(dataDir);
});
afterEach(() => {
  library.close();
  rmSync(dataDir, { recursive: true, force: true });
  rmSync(sourceDir, { recursive: true, force: true });
});

const ALICE = "viber:tel:+10000000002";
const VIBER_OWNER = "viber:tel:+10000000001";
const VIBER_DIRECT = "viber:10";
const VIBER_GROUP = "viber:20";

type RawViber = typeof viberSample & { chats: { messages: Record<string, unknown>[] }[] };

/** The Viber sample with more messages from Alice at the end of her chat. */
function viberWith(...texts: string[]): RawViber {
  const raw = structuredClone(viberSample) as RawViber;
  texts.forEach((text, index) => {
    raw.chats[0].messages.push({
      id: 900 + index,
      timestamp: 1800000000000 + index * 60000,
      authorId: 2,
      outgoing: false,
      kind: "text",
      text,
    });
  });
  return raw;
}

const viberChat = (raw: RawViber): ChatExport => viberSource.fromJson(raw);

/** The synthetic Skype export with what its newest message says replaced. */
function skypeSaying(content: string, messagetype = "RichText"): ChatExport {
  const data = skypeExport(30);
  const conversation = data.conversations.find((c) => c.id === CONVERSATION_ID)!;
  Object.assign(conversation.messages[0] as Message, { content, messagetype });
  return data;
}

const texts = (result: SearchResult) => result.hits.map((hit) => hit.text);
const count = (table: string) =>
  (library.db.query(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;

describe("a query's words", () => {
  it("are folded, with quoted words kept together", () => {
    expect(searchTerms('Ποδήλατο "Ready  Now" CAFÉ')).toEqual(["ποδηλατο", "ready now", "cafe"]);
  });

  it("leave out a quote mark with no partner, and a word given twice", () => {
    expect(searchTerms('"half hello HELLO')).toEqual(["half", "hello"]);
  });
});

describe("searching the library", () => {
  it("finds a message by a word, in any archive, and says where it is", async () => {
    const viber = await store(library, viberExport(), "Viber");
    await store(library, skypeExport(30), "Skype");

    const result = searchMessages(library, { query: "quarterly" });
    expect(result.total).toBe(1);
    expect(result.indexing).toBe(false);
    expect(result.hits[0]).toMatchObject({
      archiveId: viber.id,
      source: "viber",
      conversationId: VIBER_DIRECT,
      conversationTitle: "Alice Example (+10000000002)",
      messageId: "107",
      timestamp: new Date(1700000360000).toISOString(),
      personKey: ALICE,
      senderName: "Alice Example",
      isOwner: false,
      textCut: false,
      link: "#conversationId=viber%3A10&messageId=107",
    });
    expect(result.hits[0].text).toContain("Quarterly report.pdf");
  });

  it("doesn't mind upper and lower case, or accents, Greek ones included", async () => {
    await store(library, viberChat(viberWith("Το ποδήλατο είναι έτοιμο", "Meet me at the Café")), "Viber");

    for (const query of ["ποδήλατο", "ποδηλατο", "ΠΟΔΗΛΑΤΟ", "Ποδήλατο"]) {
      expect(texts(searchMessages(library, { query }))).toEqual(["Το ποδήλατο είναι έτοιμο"]);
    }
    // A sigma is the same letter at the end of a word
    await store(library, viberChat(viberWith("ο δρόμος")), "Viber 2");
    expect(texts(searchMessages(library, { query: "ΔΡΟΜΟΣ" }))).toEqual(["ο δρόμος"]);
    expect(texts(searchMessages(library, { query: "cafe" }))).toEqual(["Meet me at the Café"]);
  });

  it("finds part of a word, and words of one or two letters", async () => {
    await store(library, viberExport(), "Viber");

    expect(searchMessages(library, { query: "uarterl" }).hits.map((hit) => hit.messageId)).toEqual(["107"]);
    // "ok" is a whole message; "5p" is inside one
    expect(texts(searchMessages(library, { query: "5p" }))).toEqual(["Meet at 5pm?"]);
    expect(searchMessages(library, { query: "ok", conversationId: VIBER_GROUP }).hits.map((hit) => hit.text)).toContain("ok");
  });

  it("wants every word, in any order, and quoted words together", async () => {
    await store(library, viberChat(viberWith("the red bicycle is ready", "the bicycle is red")), "Viber");

    expect(searchMessages(library, { query: "ready bicycle" }).total).toBe(1);
    expect(searchMessages(library, { query: "bicycle red" }).total).toBe(2);
    expect(texts(searchMessages(library, { query: '"bicycle is red"' }))).toEqual(["the bicycle is red"]);
    expect(searchMessages(library, { query: "bicycle green" }).total).toBe(0);
  });

  it("finds quoted words across a line break or a blank line, and cuts around them", async () => {
    const long = `${"filler words here. ".repeat(30)}the last\n\nchapter begins${" and goes on.".repeat(30)}`;
    await store(library, viberChat(viberWith("first line\n\nsecond line", long)), "Viber");

    expect(texts(searchMessages(library, { query: '"line second"' }))).toEqual(["first line\n\nsecond line"]);
    const [hit] = searchMessages(library, { query: '"last chapter"' }).hits;
    expect(hit.textCut).toBe(true);
    expect(hit.text).toContain("the last\n\nchapter begins");
  });

  it("finds a Skype photo by its file name", async () => {
    await store(
      library,
      skypeSaying(
        '<URIObject type="Picture.1" uri="https://api.asm.skype.com/v1/objects/0-synthetic-photo">' +
          'To view this shared photo, go to: <a href="https://login.skype.com/x">https://login.skype.com/x</a>' +
          '<OriginalName v="holiday_beach.jpg"/><FileSize v="2048"/></URIObject>',
        "RichText/UriObject",
      ),
      "Skype",
    );

    expect(texts(searchMessages(library, { query: "holiday_beach" }))).toEqual(["📷 holiday_beach.jpg (2.0 KB)"]);
  });

  it("takes what a query says as words, never as a query language", async () => {
    await store(library, viberChat(viberWith('say "hi" OR (not) AND * col:x')), "Viber");

    for (const query of ["OR (not)", "col:x", "AND *", '"hi"', "(not", "NEAR(", "a*"]) {
      expect(() => searchMessages(library, { query })).not.toThrow();
    }
    expect(searchMessages(library, { query: "col:x" }).total).toBe(1);
    expect(searchMessages(library, { query: "(not)" }).total).toBe(1);
  });

  it("reads a Skype message as the text it shows, not as its markup", async () => {
    await store(
      library,
      skypeSaying('Tom &amp; Jerry said <b>hello</b> at <a href="https://example.com/x">the site</a>'),
      "Skype",
    );

    const [hit] = searchMessages(library, { query: "tom & jerry" }).hits;
    expect(hit.text).toBe("Tom & Jerry said hello at the site");
    expect(hit.senderName).toBe("Synthetic Other");
    expect(searchMessages(library, { query: "said hello at the" }).total).toBe(1);
    // Nothing of the markup is text
    expect(searchMessages(library, { query: "href" }).total).toBe(0);
    expect(searchMessages(library, { query: "example.com" }).total).toBe(0);
  });

  it("finds a reply by the message it quotes, and says that is where the words were", async () => {
    await store(library, viberExport(), "Viber");
    const reply = searchMessages(library, { query: "hello there", mine: true });
    expect(reply.hits.map((hit) => [hit.text, hit.foundIn])).toEqual([["Hi Alice!", "Hello there"]]);

    await store(
      library,
      skypeSaying(
        '<quote author="live:x" authorname="Someone" timestamp="1684942000" messageid="1684942000123">' +
          "<legacyquote>[1684942000] Someone: </legacyquote>an unusual quotation" +
          "<legacyquote>\n\n&lt;&lt;&lt; </legacyquote></quote>my answer",
      ),
      "Skype",
    );
    const [hit] = searchMessages(library, { query: "unusual quotation" }).hits;
    expect(hit.text).toBe("my answer");
    expect(hit.foundIn).toBe("an unusual quotation");
  });

  it("lists newest first, a page at a time, and counts them all", async () => {
    await store(library, skypeExport(30), "Skype");

    const all = searchMessages(library, { query: "synthetic message", conversationId: CONVERSATION_ID, limit: 100 });
    expect(all.total).toBe(all.hits.length);
    const times = all.hits.map((hit) => hit.timestamp!);
    expect(times).toEqual([...times].sort().reverse());

    const first = searchMessages(library, { query: "synthetic message", conversationId: CONVERSATION_ID, limit: 5 });
    const second = searchMessages(library, {
      query: "synthetic message",
      conversationId: CONVERSATION_ID,
      limit: 5,
      offset: 5,
    });
    expect(first.total).toBe(all.total);
    expect([...first.hits, ...second.hits]).toEqual(all.hits.slice(0, 10));
    // Never more than a hundred at once, whatever is asked
    expect(searchMessages(library, { limit: 5000 }).hits.length).toBe(100);
  });

  it("lists every message the limits allow when there are no words", async () => {
    await store(library, viberExport(), "Viber");
    const group = searchMessages(library, { conversationId: VIBER_GROUP, limit: 100 });
    expect(group.total).toBeGreaterThan(3);
    expect(new Set(group.hits.map((hit) => hit.conversationId))).toEqual(new Set([VIBER_GROUP]));
  });

  it("keeps to one archive, one conversation, or a stretch of time", async () => {
    const one = await store(library, skypeExport(30), "Skype one");
    const two = await store(library, skypeExport(30), "Skype two");

    // Both conversations of both archives have a message 7; "number 70" and on are the group's
    expect(searchMessages(library, { query: '"number 7"' }).total).toBe(2 * (1 + 11));
    expect(searchMessages(library, { query: '"number 7"', archiveId: Number(two.id) }).total).toBe(1 + 11);
    const inChat = searchMessages(library, {
      query: '"number 7"',
      archiveId: Number(one.id),
      conversationId: CONVERSATION_ID,
    });
    expect(inChat.hits.map((hit) => [hit.archiveId, hit.messageId])).toEqual([[one.id, messageIdFor(7)]]);
    expect(
      searchMessages(library, { query: '"number 7"', conversationId: GROUP_CONVERSATION_ID }).total,
    ).toBe(2 * 11);

    // The synthetic messages are three hours apart from 2021-01-01 08:00 UTC
    const day = searchMessages(library, {
      archiveId: Number(one.id),
      conversationId: CONVERSATION_ID,
      after: Date.UTC(2021, 0, 2),
      before: Date.UTC(2021, 0, 3),
    });
    expect(day.total).toBe(8);
    expect(day.hits.every((hit) => hit.timestamp!.startsWith("2021-01-02"))).toBe(true);
  });

  it("leaves out an archive that was removed", async () => {
    const viber = await store(library, viberExport(), "Viber");
    await store(library, skypeExport(30), "Skype");
    expect(searchMessages(library, { query: "quarterly" }).total).toBe(1);

    removeArchive(library, Number(viber.id));
    expect(searchMessages(library, { query: "quarterly" }).total).toBe(0);
    // Its text went with its rows
    expect(count("message_fts")).toBe(count("message_index"));
    expect(searchMessages(library, { query: "synthetic" }).total).toBeGreaterThan(0);
  });
});

describe("searching one person's messages", () => {
  it("finds people by name or number, with how much they wrote", async () => {
    await store(library, viberExport(), "Viber");

    const [alice] = listPeople(library, { query: "ALICE" });
    expect(alice).toMatchObject({ key: ALICE, name: "Alice Example", number: "+10000000002", isOwner: false });
    expect(alice.messages).toBeGreaterThan(5);
    expect(listPeople(library, { query: "0000002" }).map((person) => person.key)).toEqual([ALICE]);
    expect(listPeople(library).find((person) => person.key === VIBER_OWNER)?.isOwner).toBe(true);
    expect(listPeople(library, { query: "nobody of that name" })).toEqual([]);
  });

  it("names a person as their newest message does", async () => {
    await store(library, viberExport(), "Viber");
    const renamed = viberWith("a newer message");
    renamed.contacts["2"].name = "Alice Renamed";
    await store(library, viberChat(renamed), "Viber again");
    // And an older archive stored last, under the first name
    await store(library, viberExport(), "Viber once more");

    const [alice] = listPeople(library, { query: "alice" });
    expect(alice).toMatchObject({ key: ALICE, name: "Alice Renamed" });
  });

  it("keeps to what that person sent, in every chat they are in", async () => {
    await store(library, viberExport(), "Viber");

    const hers = searchMessages(library, { person: ALICE, limit: 100 });
    expect(hers.total).toBe(listPeople(library, { query: "alice" })[0].messages);
    expect(new Set(hers.hits.map((hit) => hit.personKey))).toEqual(new Set([ALICE]));
    const chats = new Set(hers.hits.map((hit) => hit.conversationId));
    expect(chats.has(VIBER_DIRECT) && chats.has(VIBER_GROUP)).toBe(true);
    // "Hi Alice!" names her, but she didn't write it
    expect(searchMessages(library, { query: "hi alice", person: ALICE }).total).toBe(0);
    expect(texts(searchMessages(library, { query: "meet", person: ALICE }))).toEqual(["Meet at 5pm?"]);
  });

  it("knows a Viber person by their number in every archive that has them", async () => {
    const first = await store(library, viberExport(), "Viber");
    const second = await store(library, viberChat(viberWith("only in the second")), "Viber again");

    const [alice] = listPeople(library, { query: "alice" });
    expect(alice.archiveIds.sort()).toEqual([first.id, second.id].sort());
    const hers = searchMessages(library, { person: ALICE, limit: 100 });
    expect(new Set(hers.hits.map((hit) => hit.archiveId))).toEqual(new Set([first.id, second.id]));
    expect(listPeople(library, { query: "alice", archiveId: Number(first.id) })[0].archiveIds).toEqual([first.id]);
  });

  it("keeps to the chat with a person, both sides of it", async () => {
    await store(library, viberExport(), "Viber");

    const chat = searchMessages(library, { chatWith: ALICE, limit: 100 });
    expect(new Set(chat.hits.map((hit) => hit.conversationId))).toEqual(new Set([VIBER_DIRECT]));
    expect(chat.hits.some((hit) => hit.isOwner)).toBe(true);
    expect(chat.hits.some((hit) => hit.personKey === ALICE)).toBe(true);
    expect(texts(searchMessages(library, { chatWith: ALICE, mine: true, query: "alice" }))).toEqual(["Hi Alice!"]);
  });

  it("does the same for Skype, where a person is their Skype ID", async () => {
    await store(library, skypeExport(30), "Skype");

    const other = listPeople(library, { query: "synthetic other" });
    expect(other.map((person: PersonFound) => person.key)).toEqual([OTHER_ID]);
    const theirs = searchMessages(library, { person: OTHER_ID, limit: 100 });
    expect(theirs.total).toBe(other[0].messages);
    expect(theirs.hits.every((hit) => hit.senderId === OTHER_ID && !hit.isOwner)).toBe(true);

    const chat = searchMessages(library, { chatWith: OTHER_ID, limit: 100 });
    expect(new Set(chat.hits.map((hit) => hit.conversationId))).toEqual(new Set([CONVERSATION_ID]));
    expect(new Set(chat.hits.map((hit) => hit.senderId))).toEqual(new Set([OWNER_ID, OTHER_ID]));
  });
});

describe("the index and what it is made from", () => {
  function writeViber(name: string, raw: RawViber) {
    const dir = join(sourceDir, "viber", name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "viber_export.json"), JSON.stringify(raw));
  }

  it("follows a later export merged into the archive", async () => {
    const roots = { viber: join(sourceDir, "viber") };
    writeViber("first", viberWith("before the merge"));
    await runImport(library, roots, "viber", "first");
    expect(searchMessages(library, { query: "after the merge" }).total).toBe(0);

    const later = viberWith("before the merge", "after the merge");
    later.exportedAt = "2025-02-01T00:00:00Z";
    writeViber("second", later);
    const result = await runImport(library, roots, "viber", "second");
    expect(result.action).toBe("merge");

    expect(searchMessages(library, { query: "after the merge" }).total).toBe(1);
    // Made again, not added to: nothing is there twice
    expect(searchMessages(library, { query: "before the merge" }).total).toBe(1);
    expect(count("message_fts")).toBe(count("message_index"));
  });

  it("is made for archives stored before there was one, when the server starts", async () => {
    await store(library, viberExport(), "Viber");
    await store(library, skypeExport(30), "Skype");
    // As a library from before the index would be
    library.db.exec("DELETE FROM message_index; UPDATE archives SET index_version = 0;");
    expect(count("message_fts")).toBe(0);
    expect(searchMessages(library, { query: "quarterly" })).toMatchObject({ total: 0, indexing: true });

    expect(await indexPending(library)).toBe(2);
    expect(searchMessages(library, { query: "quarterly" })).toMatchObject({ total: 1, indexing: false });
    expect(searchMessages(library, { query: "synthetic message" }).total).toBeGreaterThan(0);
    // Nothing is left to do the second time
    expect(await indexPending(library)).toBe(0);
  });

  it("leaves out a conversation it can't read as text, and the import still happens", async () => {
    const process = viberSource.process;
    // An adapter that gives one conversation a message whose contact card isn't text
    viberSource.process = (messages, options) => {
      const shown = process(messages, options);
      const odd = { ...shown[0], contactCard: { number: 5 as unknown as string } };
      // The direct chat (the one with the file) is left as it is
      return shown.some((message) => message.attachment?.name?.includes("Quarterly")) ? shown : [...shown, odd];
    };
    try {
      const viber = await store(library, viberExport(), "Viber");
      expect(searchMessages(library, { archiveId: Number(viber.id) }).total).toBeGreaterThan(0);
      expect(searchMessages(library, { query: "quarterly" }).total).toBe(1);
      expect(searchMessages(library, { conversationId: VIBER_GROUP }).total).toBe(0);
    } finally {
      viberSource.process = process;
    }
  });

  it("goes on to the next archive when one can't be indexed", async () => {
    await store(library, viberExport(), "Viber");
    await store(library, skypeExport(30), "Skype");
    library.db.exec("DELETE FROM message_index; UPDATE archives SET index_version = 0;");
    const exclusive = library.exclusive;
    let calls = 0;
    library.exclusive = <T,>(work: () => T | Promise<T>): Promise<T> =>
      calls++ === 0 ? Promise.reject(new Error("synthetic fault")) : exclusive(work);
    try {
      expect(await indexPending(library)).toBe(1);
    } finally {
      library.exclusive = exclusive;
    }
    expect(searchMessages(library, { query: "synthetic message" }).total).toBeGreaterThan(0);
    expect(searchMessages(library, { query: "quarterly" })).toMatchObject({ total: 0, indexing: true });
  });

  it("shows a message once, as the viewer does, under the ID a link opens", async () => {
    const data = skypeExport(30);
    await store(library, data, "Skype");
    const stored = data.conversations.reduce((sum, c) => sum + c.messages.length, 0);
    // A translation is shown with the message it translates, not as one of its own
    expect(count("message_index")).toBeLessThan(stored);
    // Once in each of the export's two conversations
    expect(searchMessages(library, { query: "other translated" }).total).toBe(2);
  });
});

describe("GET /api/search and /api/people", () => {
  const get = async (path: string) => {
    const handler = createHandler({ library });
    const response = await handler(new Request(`http://localhost${path}`));
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };

  it("search with the limits a request gives", async () => {
    const viber = await store(library, viberExport(), "Viber");

    const found = await get(`/api/search?q=${encodeURIComponent("meet")}&person=${encodeURIComponent(ALICE)}`);
    expect(found.status).toBe(200);
    expect(found.body).toMatchObject({ total: 1, indexing: false });
    expect((found.body as unknown as SearchResult).hits[0].text).toBe("Meet at 5pm?");

    const limited = await get(
      `/api/search?archive=${viber.id}&with=${encodeURIComponent(ALICE)}&mine=true&after=2023-11-14&before=2023-11-15&limit=2`,
    );
    expect(limited.status).toBe(200);
    const result = limited.body as unknown as SearchResult;
    expect(result.hits.length).toBe(2);
    expect(result.hits.every((hit) => hit.isOwner && hit.conversationId === VIBER_DIRECT)).toBe(true);

    const people = await get("/api/people?q=alice");
    expect(people.status).toBe(200);
    expect((people.body as unknown as PersonFound[])[0].key).toBe(ALICE);
  });

  it("say what is wrong with a limit they can't read", async () => {
    for (const query of ["archive=x", "mine=maybe", "after=yesterday", "before=03/01/2026", "limit=-1", "offset=two"]) {
      const { status, body } = await get(`/api/search?${query}`);
      expect([query, status]).toEqual([query, 400]);
      expect(typeof body.error).toBe("string");
    }
    expect((await get("/api/people?archive=x")).status).toBe(400);
  });
});

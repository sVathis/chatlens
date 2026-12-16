import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { MainContent } from "../components/Layout/MainContent";
import { ArchivePicker } from "../components/Layout/LibraryStart";
import { ConversationList } from "../components/Conversation/ConversationList";
import type { ChatExport } from "../model/chat";
import { skypeSource } from "../sources/skype";
import { viberSource } from "../sources/viber";
import { hasServer, memoryArchives, setArchiveStore, ServerArchiveStore } from "../storage";
import { useLibraryStore } from "../store/libraryStore";
import { useMessageStore } from "../store/messageStore";
import { fakeLibrary, type FakeArchive, type FakeLibrary } from "./fixtures/fakeLibrary";
import { installLayout } from "./fixtures/layout";
import { renderInApp, unmountApp, waitFor } from "./fixtures/renderApp";
import {
  CONVERSATION_ID,
  GROUP_CONVERSATION_ID,
  OWNER_ID,
  createSyntheticExport,
  messageIdFor,
  rawIndexFor,
} from "./fixtures/syntheticExport";
import viberSample from "./fixtures/viberSample.json";

const COUNT = 200;
const SKYPE = "1";
const VIBER = "2";

const initialState = useMessageStore.getState();
const initialLibrary = useLibraryStore.getState();
const store = () => useMessageStore.getState();
const library = () => useLibraryStore.getState();

const skype = (): ChatExport => createSyntheticExport(COUNT).chatExport;
const viber = (): ChatExport => viberSource.fromJson(structuredClone(viberSample));
const conversationOf = (id: string) => store().conversations.find((c) => c.id === id)!;
const requestsFor = (fake: FakeLibrary, pattern: RegExp) =>
  fake.requests.filter((request) => pattern.test(request));
const read = (id: string) => () => !!conversationOf(id) && !conversationOf(id).pending;

let uninstallLayout: () => void;
let fake: FakeLibrary;

/** A library with the Skype archive ("1") and the Viber one ("2", the more recent). */
function serve(
  archives: FakeArchive[] = [
    { data: skype(), label: "Skype · synthetic" },
    { data: viber(), label: "Viber · synthetic" },
  ],
) {
  fake = fakeLibrary(archives);
  setArchiveStore(fake.store);
  return fake;
}

beforeAll(() => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = false;
  uninstallLayout = installLayout();
});
afterAll(() => uninstallLayout());
beforeEach(() => {
  useMessageStore.setState(initialState, true);
  useLibraryStore.setState(initialLibrary, true);
  window.history.replaceState(null, "", "/");
});
afterEach(() => {
  unmountApp();
  store().unloadExport();
  setArchiveStore(memoryArchives);
});

describe("finding out whether there is a server", () => {
  const answering = (response: () => Response | Promise<Response>) => async () => response();

  it("takes only a ChatLens server's own answer for one", async () => {
    const health = (body: unknown) =>
      answering(() => new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } }));

    expect(await hasServer("/api/", health({ app: "chatlens", api: 1 }))).toBe(true);
    expect(await hasServer("/api/", health({ app: "something-else", api: 1 }))).toBe(false);
    expect(await hasServer("/api/", health({ app: "chatlens", api: 2 }))).toBe(false);
    expect(await hasServer("/api/", health(null))).toBe(false);
  });

  it("finds none on a static host, on a dev server's own page, or with nothing there", async () => {
    // GitHub Pages
    expect(await hasServer("/api/", answering(() => new Response("Not found", { status: 404 })))).toBe(false);
    // Vite answers any path with the app's page
    expect(await hasServer("/api/", answering(() => new Response("<!doctype html><html></html>")))).toBe(false);
    expect(await hasServer("/api/", answering(() => Promise.reject(new TypeError("Failed to fetch"))))).toBe(false);
  });

  it("asks under the path the app is served from", async () => {
    const asked: string[] = [];
    await hasServer("/chatlens/api/", async (input) => {
      asked.push(input);
      return new Response("", { status: 404 });
    });
    expect(asked).toEqual(["/chatlens/api/health"]);
  });
});

describe("the server backend", () => {
  it("lists archives, the most recently changed first, or those with a conversation", async () => {
    const { store: backend, requests } = serve();

    expect((await backend.listArchives()).map((a) => [a.id, a.label])).toEqual([
      [VIBER, "Viber · synthetic"],
      [SKYPE, "Skype · synthetic"],
    ]);
    expect((await backend.listArchives({ conversationId: GROUP_CONVERSATION_ID })).map((a) => a.id)).toEqual([SKYPE]);
    // An ID travels whole, whatever is in it
    expect(requests[1]).toBe(`/api/archives?conversation=${encodeURIComponent(GROUP_CONVERSATION_ID)}`);
  });

  it("opens an archive without its messages, and reads a conversation when asked", async () => {
    const { store: backend } = serve();
    const data = skype();

    const opened = await backend.openArchive(SKYPE);
    expect(opened).not.toHaveProperty("mediaKeys");
    expect(opened.archive).toMatchObject({ id: SKYPE, source: "skype", ownerId: OWNER_ID });
    expect(opened.conversations.map((c) => c.id)).toEqual(data.conversations.map((c) => c.id));
    for (const summary of opened.conversations) expect(summary).not.toHaveProperty("messages");

    const { messages } = await backend.loadConversation(SKYPE, CONVERSATION_ID);
    // The IDs deep links point at, in the order the viewer expects
    expect(messages.map((m) => m.id)).toEqual(
      data.conversations.find((c) => c.id === CONVERSATION_ID)!.messages.map((m) => m.id),
    );
  });

  it("says so when the library doesn't have what is asked for", async () => {
    const { store: backend } = serve();
    await expect(backend.openArchive("99")).rejects.toThrow(/no longer has this/);
    await expect(backend.loadConversation(SKYPE, "8:nobody")).rejects.toThrow(/no longer has this/);
    fake.failing = { pattern: /archives/, status: 500 };
    await expect(backend.listArchives()).rejects.toThrow(/answered 500/);
  });

  it("never asks the server for an upload", async () => {
    const { store: backend, requests } = serve();
    await expect(backend.openArchive("memory:1")).rejects.toThrow(/is an upload/);
    await expect(backend.loadConversation("memory:1", CONVERSATION_ID)).rejects.toThrow(/is an upload/);
    expect(requests).toEqual([]);
  });

  it("knows an opened archive's media, and reads a file only when something shows it", async () => {
    const metadata = JSON.stringify({ filename: "clip.mp4" });
    const { store: backend, requests } = serve([
      {
        data: skype(),
        label: "Skype",
        media: { "abc.json": metadata, "abc.1.mp4": "video", "media/Alice Example/a b&c.jpg": "photo" },
      },
    ]);
    expect(backend.media(SKYPE)).toBeUndefined();

    await backend.openArchive(SKYPE);
    const files = backend.media(SKYPE)!;
    expect(files.has("abc.1.mp4")).toBe(true);
    expect(files.has("missing.jpg")).toBe(false);
    expect(files.get("missing.jpg")).toBeUndefined();
    expect(requestsFor(fake, /\/media/)).toEqual([]);

    // Shown straight from the server, the key carried whole
    expect(await skypeSource.media.createUrl("abc", files)).toBe("/api/archives/1/media?key=abc.1.mp4");
    expect(await viberSource.media.createUrl("media/Alice Example/a b&c.jpg", files)).toBe(
      `/api/archives/1/media?key=${encodeURIComponent("media/Alice Example/a b&c.jpg")}`,
    );

    // Showing one attachment asks for its metadata three times over; it is read once
    await Promise.all([
      skypeSource.media.getMetadata("abc", files),
      skypeSource.media.getType("abc", files),
      skypeSource.media.createUrl("abc", files),
    ]);
    expect(await skypeSource.media.getType("abc", files)).toBe("video");
    expect(requestsFor(fake, /\/media/)).toEqual(["/api/archives/1/media?key=abc.json"]);
    expect(requests.every((request) => !request.includes("abc.1.mp4"))).toBe(true);
  });

  it("tries a file again after a read that failed", async () => {
    const { store: backend } = serve([{ data: skype(), label: "Skype", media: { "abc.json": "{}" } }]);
    await backend.openArchive(SKYPE);
    const file = backend.media(SKYPE)!.get("abc.json")!;
    if (file instanceof Blob) throw new Error("expected a remote file");

    fake.failing = { pattern: /\/media/, status: 500 };
    await expect(file.text()).rejects.toThrow(/answered 500/);
    fake.failing = null;
    expect(await file.text()).toBe("{}");
  });

  it("is a different backend from the one that holds uploads", () => {
    const backend = new ServerArchiveStore("/api/", async () => new Response("[]"));
    expect(backend.kind).toBe("server");
    expect(memoryArchives.kind).toBe("memory");
  });
});

describe("opening the library", () => {
  it("does nothing without a server", async () => {
    await library().start();
    expect(library()).toMatchObject({ available: false, status: "idle", archives: [] });
    expect(store().exportData).toBeNull();
  });

  it("opens the most recently changed archive, with every conversation listed but not read", async () => {
    serve();
    await library().start();

    expect(library()).toMatchObject({ available: true, status: "ready" });
    expect(library().archives.map((a) => a.id)).toEqual([VIBER, SKYPE]);
    expect(store().archiveId).toBe(VIBER);
    expect(store().exportData).toMatchObject({ source: "viber", ownerId: viber().ownerId });
    expect(store().exportData!.people).toEqual(JSON.parse(JSON.stringify(viber().people)));

    // Listed as an upload of the same export would be: same conversations, same order
    store().unloadExport();
    setArchiveStore(memoryArchives);
    store().setExportData(viber());
    const uploaded = store().conversations.map((c) => [c.id, c.messages.length]);
    const selected = store().selectedConversationId;
    store().unloadExport();
    setArchiveStore(fake.store);

    await store().openArchive(VIBER);
    expect(store().conversations.map((c) => [c.id, c.pending?.messageCount ?? c.messages.length])).toEqual(uploaded);
    expect(store().selectedConversationId).toBe(selected);
  });

  it("reads the open conversation's messages, and each other one when it is chosen", async () => {
    serve([{ data: skype(), label: "Skype" }]);
    await library().start();

    const first = store().selectedConversationId!;
    await waitFor(read(first), "the open conversation");
    const other = store().conversations.find((c) => c.id !== first)!.id;
    expect(conversationOf(other).pending).toMatchObject({ messageCount: expect.any(Number) });
    expect(conversationOf(other).messages).toEqual([]);

    store().selectConversation(other);
    await waitFor(read(other), "the chosen conversation");

    const expected = skype();
    for (const id of [first, other]) {
      expect(conversationOf(id).messages.map((m) => m.id)).toEqual(
        expected.conversations.find((c) => c.id === id)!.messages.map((m) => m.id),
      );
      // The export on screen holds the very same conversation
      expect(store().exportData!.conversations.find((c) => c.id === id)).toBe(conversationOf(id));
    }
    // Going back and forth reads nothing twice
    store().selectConversation(first);
    store().selectConversation(other);
    expect(requestsFor(fake, /\/conversation\?/)).toHaveLength(2);
  });

  it("brings a conversation's reactions with its messages", async () => {
    const data = skype();
    const target = data.conversations.find((c) => c.id === CONVERSATION_ID)!;
    target.reactions = { [target.messages[0].id]: [{ emoji: "👍", count: 3 }] };
    serve([{ data, label: "Skype" }]);

    await library().start();
    store().selectConversation(CONVERSATION_ID);
    await waitFor(read(CONVERSATION_ID), "the conversation");

    expect(conversationOf(CONVERSATION_ID).reactions).toEqual(target.reactions);
  });

  it("says why a conversation couldn't be read, and reads it when it is chosen again", async () => {
    serve([{ data: skype(), label: "Skype" }]);
    fake.failing = { pattern: /\/conversation$/, status: 500 };
    await library().start();

    const id = store().selectedConversationId!;
    await waitFor(() => store().conversationError !== null, "the failure");
    expect(store().conversationError).toMatchObject({ conversationId: id });
    expect(conversationOf(id).pending).toBeDefined();
    // It isn't asked for again and again behind the user's back
    const asked = requestsFor(fake, /\/conversation\?/).length;
    store().setNavigationError(null);
    expect(requestsFor(fake, /\/conversation\?/)).toHaveLength(asked);

    fake.failing = null;
    store().selectConversation(id);
    await waitFor(read(id), "the conversation, the second time");
    expect(store().conversationError).toBeNull();
  });

  it("reports a library that can't be listed, or an archive that can't be opened", async () => {
    serve();
    fake.failing = { pattern: /\/archives$/, status: 500 };
    await library().start();
    expect(library()).toMatchObject({ status: "failed", error: expect.stringContaining("500") });

    fake.failing = { pattern: /\/archives\/\d+$/, status: 500 };
    await library().start();
    expect(library().status).toBe("ready");
    expect(store()).toMatchObject({ archiveOpening: false, exportData: null });
    expect(store().archiveError).toContain("500");

    fake.failing = null;
    await library().start();
    expect(store().archiveError).toBeNull();
    expect(store().archiveId).toBe(VIBER);
  });

  it("shows only the last archive asked for when answers come back late", async () => {
    serve();
    await library().start();
    fake.delayMs = 30;

    const slow = store().openArchive(SKYPE);
    fake.delayMs = 0;
    await store().openArchive(VIBER);
    await slow;

    expect(store().archiveId).toBe(VIBER);
    expect(store().exportData!.source).toBe("viber");
  });

  it("drops a conversation that arrives after its archive was replaced", async () => {
    serve();
    await store().openArchive(SKYPE);
    fake.delayMs = 30;
    store().selectConversation(CONVERSATION_ID);
    fake.delayMs = 0;

    await store().openArchive(VIBER);
    await new Promise((resolve) => setTimeout(resolve, 80));

    expect(store().archiveId).toBe(VIBER);
    expect(store().conversations.some((c) => c.id === CONVERSATION_ID)).toBe(false);
  });
});

describe("links into the library", () => {
  const link = (n: number) => ({ conversationId: CONVERSATION_ID, messageId: messageIdFor(n) });

  it("opens the archive that has the linked conversation, and finds the message once it is read", async () => {
    serve();
    store().requestNavigation(link(10));

    await library().start();

    // Not the most recent archive: the one the link points into
    expect(store().archiveId).toBe(SKYPE);
    expect(store().selectedConversationId).toBe(CONVERSATION_ID);
    await waitFor(() => store().navigationTarget !== null, "the linked message");
    expect(store().navigationTarget).toMatchObject({
      conversationId: CONVERSATION_ID,
      messageId: messageIdFor(10),
      rawIndex: rawIndexFor(10, COUNT),
      status: "pending",
    });
    expect(store().navigationError).toBeNull();
  });

  it("follows a later link into another archive of the library", async () => {
    serve();
    await library().start();
    expect(store().archiveId).toBe(VIBER);

    store().requestNavigation(link(5));

    await waitFor(() => store().archiveId === SKYPE, "the link's archive");
    await waitFor(() => store().navigationTarget !== null, "the linked message");
    expect(store().navigationTarget).toMatchObject({ messageId: messageIdFor(5), rawIndex: rawIndexFor(5, COUNT) });
    expect(store().navigationError).toBeNull();
  });

  it("resolves a link to a conversation already read at once, and one not yet read after reading it", async () => {
    serve([{ data: skype(), label: "Skype" }]);
    await library().start();
    store().selectConversation(CONVERSATION_ID);
    await waitFor(read(CONVERSATION_ID), "the conversation");

    store().requestNavigation(link(3));
    expect(store().navigationTarget).toMatchObject({ rawIndex: rawIndexFor(3, COUNT) });

    const groupMessage = skype().conversations.find((c) => c.id === GROUP_CONVERSATION_ID)!.messages[7].id;
    store().requestNavigation({ conversationId: GROUP_CONVERSATION_ID, messageId: groupMessage });
    expect(store().selectedConversationId).toBe(GROUP_CONVERSATION_ID);
    expect(store().navigationTarget).toBeNull();
    await waitFor(() => store().navigationTarget !== null, "the linked message");
    expect(store().navigationTarget).toMatchObject({ messageId: groupMessage, rawIndex: 7 });
  });

  it("says a message isn't there only after reading the conversation", async () => {
    serve([{ data: skype(), label: "Skype" }]);
    store().requestNavigation({ conversationId: CONVERSATION_ID, messageId: "no-such-message" });
    await library().start();

    await waitFor(() => store().navigationError !== null, "the answer");
    expect(store().navigationError!.kind).toBe("message-not-found");
    expect(conversationOf(CONVERSATION_ID).pending).toBeUndefined();
  });

  it("keeps the error when no archive has the conversation, and asks the library once", async () => {
    serve();
    await library().start();

    store().requestNavigation({ conversationId: "8:nobody", messageId: null });
    await waitFor(() => requestsFor(fake, /conversation=8%3Anobody/).length > 0, "the lookup");
    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(store().navigationError!.kind).toBe("conversation-not-found");
    expect(store().archiveId).toBe(VIBER);
    store().setNavigationError({ ...store().navigationError! });
    expect(requestsFor(fake, /conversation=8%3Anobody/)).toHaveLength(1);
  });
});

describe("an upload beside the library", () => {
  it("is shown whole and at once, as without a server", async () => {
    serve();
    await library().start();

    store().setExportData(skype());

    expect(store().archiveId!.startsWith("memory:")).toBe(true);
    expect(store().conversations.every((c) => !c.pending && c.messages.length > 0)).toBe(true);
    const before = fake.requests.length;
    store().selectConversation(GROUP_CONVERSATION_ID);
    expect(fake.requests).toHaveLength(before);
  });
});

describe("the library on screen", () => {
  const entry = (id: string) => document.querySelector<HTMLElement>(`[data-conversation-id="${id}"]`);

  it("lists conversations with their counts and previews before any is read", async () => {
    serve([{ data: skype(), label: "Skype" }]);
    await store().openArchive(SKYPE);
    // Keep everything unread while the list is looked at
    const pendingOnly = store().conversations.filter((c) => c.pending);
    renderInApp(<ConversationList searchQuery="" />);
    await waitFor(() => entry(GROUP_CONVERSATION_ID) !== null, "the list");

    const data = skype();
    for (const conversation of pendingOnly) {
      const original = data.conversations.find((c) => c.id === conversation.id)!;
      const text = entry(conversation.id)!.textContent!;
      expect(text).toContain(String(original.messages.length));
      const preview = skypeSource.preview(original.messages, OWNER_ID);
      if (preview) expect(text).toContain(preview);
    }
  });

  it("opens the library on start-up and shows the open conversation's messages", async () => {
    serve([{ data: skype(), label: "Skype" }]);
    useLibraryStore.setState({ available: true });
    renderInApp(<MainContent />);

    await waitFor(() => document.querySelector("[data-message-id]") !== null, "the messages");
    expect(document.querySelector("[data-library-opening]")).toBeNull();
    expect(document.querySelector("[data-conversation-pending]")).toBeNull();
    // Never the upload screen on the way
    expect(document.body.textContent).not.toContain("Upload Your Chat Export");
  });

  it("offers the upload screen, with a note, when the library is empty", async () => {
    serve([]);
    useLibraryStore.setState({ available: true });
    renderInApp(<MainContent />);

    await waitFor(() => document.querySelector("[data-library-empty]") !== null, "the note");
    expect(document.body.textContent).toContain("Upload Your Chat Export");
  });

  it("lets the user choose between archives", async () => {
    serve();
    await library().start();
    renderInApp(<ArchivePicker />);
    const picker = () => document.querySelector<HTMLSelectElement>("[data-archive-picker]");
    await waitFor(() => picker() !== null, "the picker");

    expect(Array.from(picker()!.options).map((o) => o.textContent)).toEqual([
      "Viber · synthetic",
      "Skype · synthetic",
    ]);
    expect(picker()!.value).toBe(VIBER);

    picker()!.value = SKYPE;
    picker()!.dispatchEvent(new Event("change", { bubbles: true }));
    await waitFor(() => store().archiveId === SKYPE, "the other archive");
    expect(store().exportData!.source).toBe("skype");
  });

  it("offers no choice with one archive, or without a server", async () => {
    renderInApp(<ArchivePicker />);
    expect(document.querySelector("[data-archive-picker]")).toBeNull();
    unmountApp();

    serve([{ data: skype(), label: "Skype" }]);
    await library().start();
    renderInApp(<ArchivePicker />);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(document.querySelector("[data-archive-picker]")).toBeNull();
  });
});

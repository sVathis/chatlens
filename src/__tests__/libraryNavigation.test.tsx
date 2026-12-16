import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { MainContent } from "../components/Layout/MainContent";
import { ArchivePicker } from "../components/Layout/LibraryStart";
import { applyLocationToStore } from "../hooks/useDeepLinkNavigation";
import type { ChatExport } from "../model/chat";
import { viberSource } from "../sources/viber";
import { memoryArchives, setArchiveStore } from "../storage";
import { useLibraryStore } from "../store/libraryStore";
import { useMessageStore } from "../store/messageStore";
import { buildDeepLinkUrl } from "../utils/deepLink";
import { fakeLibrary, type FakeArchive, type FakeLibrary } from "./fixtures/fakeLibrary";
import { installLayout } from "./fixtures/layout";
import { renderInApp, unmountApp, waitFor } from "./fixtures/renderApp";
import {
  CONVERSATION_ID,
  createSyntheticExport,
  messageIdFor,
  rawIndexFor,
} from "./fixtures/syntheticExport";
import viberSample from "./fixtures/viberSample.json";

// Several archives in one library: exports of the same account that share conversations,
// links that belong to one of them, and the user choosing between them.

const initialState = useMessageStore.getState();
const initialLibrary = useLibraryStore.getState();
const store = () => useMessageStore.getState();
const library = () => useLibraryStore.getState();
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const OLD_COUNT = 200;
const skype = (count: number): ChatExport => createSyntheticExport(count).chatExport;
const viber = (): ChatExport => viberSource.fromJson(structuredClone(viberSample));
/** The same export without one message of the main conversation, as a later export may be. */
function without(data: ChatExport, messageId: string): ChatExport {
  return {
    ...data,
    conversations: data.conversations.map((c) =>
      c.id === CONVERSATION_ID ? { ...c, messages: c.messages.filter((m) => m.id !== messageId) } : c,
    ),
  };
}
const conversationOf = (id: string) => store().conversations.find((c) => c.id === id)!;
const read = (id: string) => () => !!conversationOf(id) && !conversationOf(id).pending;

let uninstallLayout: () => void;
let fake: FakeLibrary;

/** Archives get the IDs "1", "2", … in this order; the last is the most recently changed. */
function serve(archives: FakeArchive[]) {
  fake = fakeLibrary(archives);
  setArchiveStore(fake.store);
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

describe("a link to a message only one of two overlapping archives has", () => {
  const ONLY_IN_OLDER = messageIdFor(40);
  const link = { conversationId: CONVERSATION_ID, messageId: ONLY_IN_OLDER };
  const OLDER = "1";
  const NEWER = "2";
  const overlapping = () =>
    serve([
      { data: skype(OLD_COUNT), label: "Skype · older" },
      { data: without(skype(OLD_COUNT), ONLY_IN_OLDER), label: "Skype · newer" },
    ]);

  it("opens the archive that has the message, not the most recent one with the conversation", async () => {
    overlapping();
    store().requestNavigation(link);

    await library().start();

    expect(store().archiveId).toBe(OLDER);
    await waitFor(() => store().navigationTarget !== null, "the linked message");
    expect(store().navigationTarget).toMatchObject({
      messageId: ONLY_IN_OLDER,
      rawIndex: rawIndexFor(40, OLD_COUNT),
    });
    expect(store().navigationError).toBeNull();
  });

  it("moves from the archive that lacks the message to the one that has it", async () => {
    overlapping();
    await library().start();
    expect(store().archiveId).toBe(NEWER);

    store().requestNavigation(link);

    // The newer archive has the conversation, so the message is only missed once it is read
    await waitFor(() => store().archiveId === OLDER, "the archive with the message");
    await waitFor(() => store().navigationTarget !== null, "the linked message");
    expect(store().navigationTarget).toMatchObject({ messageId: ONLY_IN_OLDER });
    expect(store().navigationError).toBeNull();
  });

  it("stays put, and says so, when no archive has the message", async () => {
    overlapping();
    await library().start();

    store().requestNavigation({ conversationId: CONVERSATION_ID, messageId: "no-such-message" });
    await waitFor(() => store().navigationError !== null, "the answer");
    await sleep(40);

    expect(store().navigationError!.kind).toBe("message-not-found");
    expect(store().archiveId).toBe(NEWER);
    // Asked once, not again with every change on screen
    store().setNavigationError({ ...store().navigationError! });
    await sleep(20);
    expect(fake.requests.filter((r) => r.includes("message=no-such-message"))).toHaveLength(1);
  });

  it("opens an archive that has the conversation when none has the message", async () => {
    serve([
      { data: viber(), label: "Viber" },
      { data: skype(OLD_COUNT), label: "Skype" },
      { data: viber(), label: "Viber again" },
    ]);
    store().requestNavigation({ conversationId: CONVERSATION_ID, messageId: "no-such-message" });

    await library().start();

    // Not the most recent archive: the one where the conversation is, to say what is missing
    expect(store().archiveId).toBe("2");
    await waitFor(() => store().navigationError !== null, "the answer");
    expect(store().navigationError!.kind).toBe("message-not-found");
  });

  it("asks the library by message, in the link's own conversation", async () => {
    overlapping();
    store().requestNavigation(link);
    await library().start();

    expect(fake.requests).toContain(
      `/api/archives?conversation=${encodeURIComponent(CONVERSATION_ID)}&message=${ONLY_IN_OLDER}`,
    );
  });
});

describe("choosing an archive by hand", () => {
  const SKYPE = "1";
  const VIBER = "2";
  const OTHER = "3";
  const link = { conversationId: CONVERSATION_ID, messageId: messageIdFor(10) };
  const three = () =>
    serve([
      { data: skype(OLD_COUNT), label: "Skype" },
      { data: viber(), label: "Viber" },
      { data: viber(), label: "Viber again" },
    ]);

  /** Opens the link as the browser does: it is in the URL, and applied from there. */
  function follow(target: typeof link) {
    window.history.pushState(null, "", buildDeepLinkUrl(target));
    applyLocationToStore();
  }

  it("stays on the chosen archive after a link took the user to another", async () => {
    three();
    follow(link);
    await library().start();
    await waitFor(() => store().navigationTarget !== null, "the linked message");
    expect(store().archiveId).toBe(SKYPE);

    await library().chooseArchive(VIBER);
    await sleep(60);

    expect(store().archiveId).toBe(VIBER);
    expect(store().exportData!.source).toBe("viber");
    // The link is left behind: not in the store, not in the URL, and no error about it
    expect(store().requestedDeepLink).toBeNull();
    expect(store().navigationError).toBeNull();
    expect(window.location.hash).toBe("");
    // Nothing went looking for the link's archive again: only start-up asked, once
    expect(fake.requests.filter((r) => r.includes("conversation="))).toHaveLength(1);
  });

  it("does the same every time, not only the first", async () => {
    three();
    follow(link);
    await library().start();

    for (const chosen of [VIBER, OTHER, VIBER]) {
      await library().chooseArchive(chosen);
      await sleep(30);
      expect(store().archiveId).toBe(chosen);
    }
  });

  it("is not undone by a search for a link's archive that was still under way", async () => {
    three();
    await library().start();
    expect(store().archiveId).toBe(OTHER);

    // The library is slow to say where the link belongs…
    fake.delayMs = 60;
    store().requestNavigation(link);
    await sleep(10);
    // …and the user picks an archive meanwhile, which is itself slow to open
    const chosen = library().chooseArchive(VIBER);
    await chosen;
    fake.delayMs = 0;
    await sleep(120);

    expect(store().archiveId).toBe(VIBER);
    expect(store().archiveOpening).toBe(false);
  });

  it("still follows a link that comes after the choice", async () => {
    three();
    await library().start();
    await library().chooseArchive(VIBER);

    follow(link);

    await waitFor(() => store().archiveId === SKYPE, "the link's archive");
    await waitFor(() => store().navigationTarget !== null, "the linked message");
  });

  it("goes through the picker", async () => {
    three();
    follow(link);
    await library().start();
    renderInApp(<ArchivePicker />);
    const picker = () => document.querySelector<HTMLSelectElement>("[data-archive-picker]");
    await waitFor(() => picker()?.value === SKYPE, "the picker");

    picker()!.value = VIBER;
    picker()!.dispatchEvent(new Event("change", { bubbles: true }));
    await waitFor(() => store().archiveId === VIBER, "the chosen archive");
    await sleep(60);

    expect(store().archiveId).toBe(VIBER);
    expect(picker()!.value).toBe(VIBER);
  });
});

describe("an archive that can't be opened while another is on screen", () => {
  const SKYPE = "1";
  const VIBER = "2";
  const two = () =>
    serve([
      { data: skype(OLD_COUNT), label: "Skype · synthetic" },
      { data: viber(), label: "Viber · synthetic" },
    ]);
  const notice = () => document.querySelector<HTMLElement>("[data-archive-error]");

  it("leaves the open archive as it was, and remembers which one failed", async () => {
    two();
    await library().start();
    await waitFor(read(store().selectedConversationId!), "the open conversation");
    const before = store().exportData;
    fake.failing = { pattern: /\/archives\/1$/, status: 500 };

    await library().chooseArchive(SKYPE);

    expect(store().archiveId).toBe(VIBER);
    expect(store().exportData).toBe(before);
    expect(store()).toMatchObject({ archiveOpening: false, archiveAsked: SKYPE });
    expect(store().archiveError).toContain("500");
    // Its media is still known: it wasn't let go of for an archive that never arrived
    expect(fake.store.media(VIBER)).toBeDefined();
  });

  it("says so on screen, and opens the archive when asked again", async () => {
    two();
    useLibraryStore.setState({ available: true });
    renderInApp(<MainContent />);
    await waitFor(() => document.querySelector("[data-message-id]") !== null, "the open archive");
    expect(notice()).toBeNull();

    fake.failing = { pattern: /\/archives\/1$/, status: 500 };
    await library().chooseArchive(SKYPE);
    await waitFor(() => notice() !== null, "the failure");

    expect(notice()!.textContent).toContain("Couldn't open Skype · synthetic");
    expect(notice()!.textContent).toContain("still shown");
    // The archive that was open is still there to read
    expect(document.querySelector("[data-message-id]")).not.toBeNull();

    fake.failing = null;
    const retry = Array.from(notice()!.querySelectorAll("button")).find((b) => b.textContent === "Try again")!;
    retry.click();

    await waitFor(() => store().archiveId === SKYPE, "the archive, the second time");
    await waitFor(() => notice() === null, "the failure to go");
  });

  it("shows that an archive is on its way while the open one stays", async () => {
    two();
    useLibraryStore.setState({ available: true });
    renderInApp(<MainContent />);
    await waitFor(() => document.querySelector("[data-message-id]") !== null, "the open archive");

    fake.delayMs = 80;
    const opening = library().chooseArchive(SKYPE);
    await waitFor(() => document.querySelector("[data-archive-opening]") !== null, "the progress");
    expect(document.querySelector("[data-archive-opening]")!.textContent).toContain("Skype · synthetic");
    expect(store().archiveId).toBe(VIBER);

    fake.delayMs = 0;
    await opening;
    await waitFor(() => document.querySelector("[data-archive-opening]") === null, "the progress to go");
    expect(store().archiveId).toBe(SKYPE);
  });
});

describe("an archive read again after an import changed it", () => {
  const ARCHIVE = "1";
  const BEFORE = 50;
  const AFTER = 200;

  /** One archive, with a conversation being read (slowly) as the archive was before the import. */
  async function readingAsItWas() {
    const archives: FakeArchive[] = [{ data: skype(BEFORE), label: "Skype" }];
    serve(archives);
    await library().start();
    await waitFor(read(store().selectedConversationId!), "the conversation the archive opens on");
    if (store().selectedConversationId === CONVERSATION_ID) throw new Error("expected another conversation to open first");

    fake.delayMs = 80;
    store().selectConversation(CONVERSATION_ID);
    fake.delayMs = 0;
    // The import: the archive now has more messages
    archives[0] = { data: skype(AFTER), label: "Skype" };
    return archives;
  }
  const askedFor = () => fake.requests.filter((r) => r.includes(encodeURIComponent(CONVERSATION_ID)) && r.includes("/conversation"));

  it("takes the conversation as the import left it, not an answer asked for before", async () => {
    await readingAsItWas();
    const revision = store().archiveRevision;

    await library().refresh(ARCHIVE);

    expect(store().archiveRevision).toBeGreaterThan(revision);
    expect(store().selectedConversationId).toBe(CONVERSATION_ID);
    await waitFor(read(CONVERSATION_ID), "the conversation, read again");
    expect(conversationOf(CONVERSATION_ID).messages).toHaveLength(AFTER);
    // Asked for anew, though the earlier request for the very same conversation was still out
    expect(askedFor()).toHaveLength(2);

    // The earlier answer arrives now, with the conversation as it was: it is not taken
    await sleep(140);
    expect(conversationOf(CONVERSATION_ID).messages).toHaveLength(AFTER);
    expect(store().exportData!.conversations.find((c) => c.id === CONVERSATION_ID)!.messages).toHaveLength(AFTER);
  });

  it("isn't told of a failure that belongs to the earlier reading", async () => {
    await readingAsItWas();

    await library().refresh(ARCHIVE);
    await waitFor(read(CONVERSATION_ID), "the conversation, read again");
    // The request made before the import fails when it finally comes back
    fake.failing = { pattern: /\/conversation$/, status: 500 };
    await sleep(140);

    expect(store().conversationError).toBeNull();
    expect(conversationOf(CONVERSATION_ID).messages).toHaveLength(AFTER);
  });
});

describe("two archives with the same conversation", () => {
  const LONG = "1";
  const SHORT = "2";
  const SHORT_COUNT = 50;
  const both = () =>
    serve([
      { data: skype(OLD_COUNT), label: "Skype · long" },
      { data: skype(SHORT_COUNT), label: "Skype · short" },
    ]);
  const row = (messageId: string) => document.querySelector(`[data-message-id="${messageId}"]`);

  it("reads the conversation anew from the archive switched to", async () => {
    both();
    await store().openArchive(LONG);
    store().selectConversation(CONVERSATION_ID);
    await waitFor(read(CONVERSATION_ID), "the long conversation");
    expect(conversationOf(CONVERSATION_ID).messages).toHaveLength(OLD_COUNT);
    store().cacheProcessedMessages(CONVERSATION_ID, [], false);

    await library().chooseArchive(SHORT);
    store().selectConversation(CONVERSATION_ID);
    await waitFor(read(CONVERSATION_ID), "the short conversation");

    expect(conversationOf(CONVERSATION_ID).messages).toHaveLength(SHORT_COUNT);
    // Nothing processed for the other archive's conversation is kept
    expect(store().getProcessedMessages(CONVERSATION_ID, false)).toBeNull();
    // The archive left behind is let go of; the one on screen is not
    expect(fake.store.media(LONG)).toBeUndefined();
    expect(fake.store.media(SHORT)).toBeDefined();
  });

  it("shows the messages of the archive on screen, never the other's", async () => {
    both();
    useLibraryStore.setState({ available: true });
    renderInApp(<MainContent />);
    await waitFor(() => store().archiveId === SHORT, "the library");
    store().selectConversation(CONVERSATION_ID);
    // The newest message of each archive's copy of the conversation
    const newestShort = messageIdFor(SHORT_COUNT - 1);
    const newestLong = messageIdFor(OLD_COUNT - 1);
    await waitFor(() => row(newestShort) !== null, "the short conversation");

    await library().chooseArchive(LONG);
    store().selectConversation(CONVERSATION_ID);
    await waitFor(() => row(newestLong) !== null, "the long conversation");

    await library().chooseArchive(SHORT);
    store().selectConversation(CONVERSATION_ID);
    await waitFor(() => row(newestShort) !== null, "the short conversation again");
    expect(row(newestLong)).toBeNull();
  });
});

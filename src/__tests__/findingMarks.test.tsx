import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { FindingsScreen } from "../components/Layout/FindingsScreen";
import { MainContent } from "../components/Layout/MainContent";
import type { ChatExport } from "../model/chat";
import { viberSource } from "../sources/viber";
import { memoryArchives, setArchiveStore, type Finding } from "../storage";
import { MARKS_SETTING, WHOSE_SETTING, useFindingsStore } from "../store/findingsStore";
import { useLibraryStore } from "../store/libraryStore";
import { useMessageStore } from "../store/messageStore";
import { fakeLibrary, type FakeLibrary } from "./fixtures/fakeLibrary";
import { installLayout } from "./fixtures/layout";
import { renderInApp, unmountApp, waitFor } from "./fixtures/renderApp";
import viberSample from "./fixtures/viberSample.json";

// Marks on the messages that have a finding, and the one switch that takes every trace of
// them away. The messages are the Viber exporter's own sample; the findings are made up.

const initialState = useMessageStore.getState();
const initialLibrary = useLibraryStore.getState();
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const VIBER_DIRECT = "viber:10";

const viber = (): ChatExport => viberSource.fromJson(structuredClone(viberSample));

const finding = (id: number, messageId: string, extra: Partial<Finding> = {}): Finding => ({
  findingId: String(id),
  run: "viber-analysis-1",
  source: "viber",
  category: "sarcasm",
  severity: "low",
  confidence: "medium",
  quote: `Made-up quote ${id}`,
  reason: `Made-up reason ${id}`,
  caveat: `Made-up caveat ${id}`,
  timestamp: "2023-11-14T22:13:20.000Z",
  senderName: "Alice Example",
  inLibrary: true,
  archiveId: "1",
  personKey: "viber:tel:+10000000002",
  isOwner: false,
  conversationId: VIBER_DIRECT,
  conversationTitle: "Alice Example",
  messageId,
  link: `#conversationId=viber%3A10&messageId=${messageId}`,
  ...extra,
});

let fake: FakeLibrary;

/** A library with the Viber archive ("1"), whose chat with Alice has findings on two messages. */
function serve(marked = true) {
  fake = fakeLibrary([{ data: viber(), label: "Viber" }]);
  if (marked) {
    fake.findings["1"] = {
      [VIBER_DIRECT]: {
        // Alice's message, with two findings, the gravest first
        "103": [finding(1, "103", { severity: "high", category: "threat" }), finding(2, "103")],
        // The owner's own
        "102": [finding(3, "102", { severity: "medium", category: "belittling", isOwner: true })],
      },
    };
  }
  setArchiveStore(fake.store);
  useLibraryStore.setState({ available: true });
}

const row = (messageId: string) => document.querySelector<HTMLElement>(`[data-message-id="${messageId}"]`);
const mark = (messageId: string) => row(messageId)?.querySelector<HTMLElement>("[data-finding-mark]") ?? null;
const marks = () => Array.from(document.querySelectorAll<HTMLElement>("[data-finding-mark]"));
const findingRequests = () => fake.requests.filter((request) => /\/archives\/\d+\/findings/.test(request));

/** Opens the library's chat with Alice and waits for its messages. */
async function show() {
  window.history.replaceState(null, "", `/#conversationId=${encodeURIComponent(VIBER_DIRECT)}`);
  renderInApp(
    <>
      <MainContent />
      <FindingsScreen />
    </>,
  );
  await waitFor(() => row("103") !== null, "the messages");
}

/** What the message rows look like, without anything that changes from one render to the next. */
const snapshot = () =>
  Array.from(document.querySelectorAll<HTMLElement>(".chatlens-message-row"))
    .map((element) => element.outerHTML.replace(/mantine-[a-z0-9]+/gi, "mantine-id"))
    .join("\n");

let uninstallLayout: () => void;
beforeAll(() => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = false;
  uninstallLayout = installLayout();
});
afterAll(() => uninstallLayout());
beforeEach(() => {
  window.localStorage.clear();
  useMessageStore.setState(initialState, true);
  useLibraryStore.setState(initialLibrary, true);
  useFindingsStore.setState({ screenOpen: false, marksOn: true, whose: "all", marks: null, marksKey: null });
});
afterEach(() => {
  unmountApp();
  document.body.innerHTML = "";
  useMessageStore.getState().unloadExport();
  setArchiveStore(memoryArchives);
});

describe("marks on messages that have a finding", () => {
  it("marks those messages and no others, coloured by the gravest finding", async () => {
    serve();
    await show();
    await waitFor(() => marks().length === 2, "the marks");

    expect(findingRequests()).toEqual(["/api/archives/1/findings?id=viber%3A10"]);
    expect(mark("103")!.dataset.findingMark).toBe("high");
    expect(mark("103")!.dataset.findingCount).toBe("2");
    expect(mark("103")!.getAttribute("aria-label")).toBe("2 findings, the gravest high");
    expect(mark("102")!.dataset.findingMark).toBe("medium");
    expect(mark("102")!.getAttribute("aria-label")).toBe("Finding: Medium, belittling");
    expect(mark("101")).toBeNull();
    // A line down the bubble's side, the flag at the other: right for the owner's own
    expect(row("103")!.querySelector<HTMLElement>("[data-finding-line]")!.style.left).toBe("0px");
    expect(mark("103")!.style.right).toBe("0px");
    expect(row("102")!.querySelector<HTMLElement>("[data-finding-line]")!.style.right).toBe("0px");
    expect(mark("102")!.style.left).toBe("0px");
  });

  it("says what the analysis said when a mark is opened, as text", async () => {
    serve();
    fake.findings["1"][VIBER_DIRECT]["103"][0].quote = "<b>bold</b> <img src=x onerror=1>";
    await show();
    await waitFor(() => mark("103") !== null, "the mark");

    mark("103")!.click();
    const popover = () => document.querySelector<HTMLElement>("[data-finding-popover]");
    await waitFor(() => popover() !== null, "what the analysis said");
    expect(popover()!.querySelectorAll("[data-finding-details]")).toHaveLength(2);
    expect(popover()!.textContent).toContain("Threat");
    expect(popover()!.textContent).toContain("<b>bold</b> <img src=x onerror=1>");
    expect(popover()!.querySelector("b, img")).toBeNull();
    expect(popover()!.textContent).toContain("Made-up reason 1");
    expect(popover()!.textContent).toContain("Made-up caveat 2");
    expect(popover()!.textContent).toContain("viber-analysis-1");
    expect(popover()!.textContent).toContain("opinion");
  });

  it("takes no room: a marked row has the same bubble as an unmarked one", async () => {
    serve();
    await show();
    await waitFor(() => marks().length === 2, "the marks");

    // Everything a mark adds is laid over the row
    for (const added of document.querySelectorAll<HTMLElement>("[data-finding-mark], [data-finding-line]")) {
      expect(added.style.position).toBe("absolute");
    }
    const marked = snapshot();
    useFindingsStore.getState().setMarksOn(false);
    await waitFor(() => marks().length === 0, "the marks to go");
    const strip = (html: string) =>
      html
        .replace(/<span aria-hidden="true" data-finding-line[^>]*><\/span>/g, "")
        .replace(/<button[^>]*data-finding-mark[\s\S]*?<\/button>/g, "")
        .replace(/ chatlens-has-finding/g, "");
    expect(strip(marked)).toBe(snapshot());
  });
});

describe("the switch for the marks", () => {
  it("off: nothing is drawn, nothing is asked, and the messages are exactly as without findings", async () => {
    // What the conversation looks like in a library that has no findings at all
    serve(false);
    useFindingsStore.getState().setMarksOn(false);
    await show();
    await sleep(50);
    const plain = snapshot();
    unmountApp();
    document.body.innerHTML = "";
    useMessageStore.setState(initialState, true);
    useLibraryStore.setState(initialLibrary, true);

    // And in one that has them, with the marks off
    serve();
    await show();
    await sleep(100);

    expect(marks()).toHaveLength(0);
    expect(document.querySelector("[data-finding-line], [data-finding-popover]")).toBeNull();
    expect(findingRequests()).toEqual([]);
    expect(useFindingsStore.getState().marks).toBeNull();
    expect(snapshot()).toBe(plain);
    expect(plain).not.toContain("finding");
  });

  it("turns the marks off and on from the Findings screen, at once", async () => {
    serve();
    await show();
    await waitFor(() => marks().length === 2, "the marks");

    useFindingsStore.getState().openScreen();
    const toggle = () => document.querySelector<HTMLInputElement>("input[data-findings-marks-switch], [data-findings-marks-switch] input");
    await waitFor(() => toggle() !== null, "the switch");
    expect(toggle()!.checked).toBe(true);

    toggle()!.click();
    await waitFor(() => marks().length === 0, "the marks to go");
    expect(toggle()!.checked).toBe(false);
    expect(document.querySelector("[data-finding-line]")).toBeNull();
    expect(row("103")!.getAttribute("style")).toBeNull();
    expect(row("103")!.className).toBe("chatlens-message-row");
    expect(window.localStorage.getItem(MARKS_SETTING)).toBe("off");
    expect(useFindingsStore.getState().marks).toBeNull();

    const asked = findingRequests().length;
    toggle()!.click();
    await waitFor(() => marks().length === 2, "the marks again");
    expect(window.localStorage.getItem(MARKS_SETTING)).toBe("on");
    expect(findingRequests()).toHaveLength(asked + 1);
  });

  it("is on until turned off, and stays as it was left", async () => {
    vi.resetModules();
    const fresh = async () => (await import("../store/findingsStore")).useFindingsStore.getState().marksOn;
    expect(await fresh()).toBe(true);

    window.localStorage.setItem(MARKS_SETTING, "off");
    vi.resetModules();
    expect(await fresh()).toBe(false);
  });
});

describe("whose messages are marked", () => {
  const select = () => document.querySelector<HTMLSelectElement>("select[data-findings-whose], [data-findings-whose] select");
  function choose(value: string) {
    const element = select()!;
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(element, value);
    element.dispatchEvent(new Event("change", { bubbles: true }));
  }

  it("follows the Findings screen's choice, at once and without asking again", async () => {
    serve();
    await show();
    await waitFor(() => marks().length === 2, "the marks");
    const asked = findingRequests().length;

    useFindingsStore.getState().openScreen();
    await waitFor(() => select() !== null, "the choice");
    expect(select()!.value).toBe("all");

    choose("others");
    await waitFor(() => marks().length === 1, "the owner's mark to go");
    expect(mark("103")).not.toBeNull();
    expect(mark("102")).toBeNull();
    // Nothing is left on the row that lost its mark
    expect(row("102")!.className).toBe("chatlens-message-row");
    expect(row("102")!.querySelector("[data-finding-line]")).toBeNull();
    expect(window.localStorage.getItem(WHOSE_SETTING)).toBe("others");

    choose("mine");
    await waitFor(() => mark("102") !== null, "the owner's mark");
    expect(mark("103")).toBeNull();

    choose("all");
    await waitFor(() => marks().length === 2, "both marks");
    expect(window.localStorage.getItem(WHOSE_SETTING)).toBe("all");
    expect(findingRequests()).toHaveLength(asked);
  });

  it("stays as it was left, for the marks and for the screen", async () => {
    window.localStorage.setItem(WHOSE_SETTING, "others");
    vi.resetModules();
    const fresh = async () => (await import("../store/findingsStore")).useFindingsStore.getState().whose;
    expect(await fresh()).toBe("others");

    // Anything else kept there is taken for no choice
    window.localStorage.setItem(WHOSE_SETTING, "nobody");
    vi.resetModules();
    expect(await fresh()).toBe("all");

    useFindingsStore.setState({ whose: "others" });
    serve();
    await show();
    await waitFor(() => marks().length === 1, "the one mark");
    expect(mark("102")).toBeNull();
    useFindingsStore.getState().openScreen();
    await waitFor(() => select() !== null, "the choice");
    expect(select()!.value).toBe("others");
    await waitFor(() => fake.requests.some((request) => request.includes("mine=false")), "the list asked for other people's");
  });
});

describe("where there is nothing to mark", () => {
  it("asks nothing about an uploaded export", async () => {
    serve();
    useMessageStore.getState().setExportData(viber());
    renderInApp(<MainContent />);
    useMessageStore.getState().selectConversation(VIBER_DIRECT);
    await waitFor(() => row("103") !== null, "the messages");
    await sleep(50);

    expect(findingRequests()).toEqual([]);
    expect(marks()).toHaveLength(0);
  });

  it("shows the conversation unmarked when its findings can't be read, and doesn't keep asking", async () => {
    serve();
    fake.failing = { pattern: /\/findings$/, status: 502 };
    await show();
    await sleep(150);

    expect(marks()).toHaveLength(0);
    expect(row("103")).not.toBeNull();
    expect(findingRequests()).toHaveLength(1);
  });

  it("reads the marks again when the findings were read again", async () => {
    serve();
    await show();
    await waitFor(() => marks().length === 2, "the marks");

    delete fake.findings["1"][VIBER_DIRECT]["102"];
    useFindingsStore.getState().forgetMarks();
    await waitFor(() => marks().length === 1, "the marks as they are now");
    expect(mark("103")).not.toBeNull();
  });
});

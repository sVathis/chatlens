import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { FindingsButton, FindingsScreen } from "../components/Layout/FindingsScreen";
import {
  ServerArchiveStore,
  getArchiveStore,
  memoryArchives,
  setArchiveStore,
  type ArchiveStore,
  type ArchiveSummary,
  type Finding,
  type FindingRun,
  type FindingsFilter,
  type FindingsResult,
  type FindingsScan,
} from "../storage";
import { useFindingsStore } from "../store/findingsStore";
import { useLibraryStore } from "../store/libraryStore";
import { useMessageStore } from "../store/messageStore";
import { installLayout } from "./fixtures/layout";
import { renderInApp, unmountApp, waitFor } from "./fixtures/renderApp";

// The Findings screen against made-up findings: what it shows, and what it asks the server
// for. The server's own behaviour is tested in server/__tests__/findings.test.ts.

const initialState = useMessageStore.getState();
const initialLibrary = useLibraryStore.getState();
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const finding = (id: number, extra: Partial<Finding> = {}): Finding => ({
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
  conversationId: "viber:10",
  conversationTitle: "Alice Example",
  messageId: String(100 + id),
  link: `#conversationId=viber%3A10&messageId=${100 + id}`,
  ...extra,
});

const RUNS: FindingRun[] = [
  {
    run: "viber-analysis-1",
    sources: ["viber"],
    findings: 40,
    bySeverity: { high: 3, low: 37 },
    conversationIds: ["viber:10"],
    modifiedAt: "2026-11-21T10:00:00.000Z",
    importedAt: "2026-12-28T10:00:00.000Z",
  },
  {
    run: "skype-analysis-1",
    sources: ["skype"],
    findings: 2,
    bySeverity: { medium: 2 },
    conversationIds: ["8:live:.cid.synthetic-other"],
    modifiedAt: "2026-11-21T10:00:00.000Z",
    importedAt: "2026-12-28T10:00:00.000Z",
  },
];

/** Findings the test scripts, and a record of what was asked for. */
function findings(all: Finding[], runs = RUNS) {
  const state = {
    all,
    runs,
    asked: [] as FindingsFilter[],
    scans: 0,
    scan: { available: true, imported: ["viber-analysis-2"], unchanged: 2, removed: [], problems: [] } as FindingsScan,
    fails: null as Error | null,
    scanFails: null as Error | null,
    opened: [] as string[],
  };
  const archive: ArchiveSummary = { id: "1", source: "viber", ownerId: "owner", exportedAt: "", label: "Viber" };
  const backend: ArchiveStore = {
    kind: "server",
    listArchives: async () => [archive, { ...archive, id: "2", source: "skype", label: "Skype" }],
    openArchive: async (archiveId) => {
      state.opened.push(archiveId);
      // Only the second archive has the chat the findings are about
      const conversations =
        archiveId === "2"
          ? [{ id: "viber:10", title: "Alice Example", lastActivity: "2023-11-14T22:13:20.000Z", messageCount: 2, preview: "" }]
          : [];
      return { archive: { ...archive, id: archiveId }, people: {}, conversations };
    },
    loadConversation: async () => ({ messages: [] }),
    media: () => undefined,
    release: () => {},
    avatars: memoryArchives.avatars,
    findings: {
      list: async (filter = {}) => {
        state.asked.push(filter);
        if (state.fails) throw state.fails;
        const matching = state.all.filter(
          (item) =>
            (!filter.run || item.run === filter.run) &&
            (!filter.severities || filter.severities.includes(item.severity)) &&
            (!filter.categories || filter.categories.includes(item.category)) &&
            (filter.mine === undefined || item.isOwner === filter.mine) &&
            (!filter.query || item.quote.includes(filter.query)),
        );
        const tally = (label: (item: Finding) => string) => {
          const counts: Record<string, number> = {};
          for (const item of matching) counts[label(item)] = (counts[label(item)] ?? 0) + 1;
          return counts;
        };
        const offset = filter.offset ?? 0;
        return {
          total: matching.length,
          bySeverity: tally((item) => item.severity),
          byCategory: tally((item) => item.category),
          findings: matching.slice(offset, offset + (filter.limit ?? 30)),
          runs: state.runs.length,
          indexing: false,
        } satisfies FindingsResult;
      },
      runs: async () => state.runs,
      ofConversation: async () => ({}),
      rescan: async () => {
        state.scans++;
        if (state.scanFails) throw state.scanFails;
        return state.scan;
      },
    },
  };
  setArchiveStore(backend);
  useLibraryStore.setState({ available: true, status: "ready" });
  return state;
}

const screen = () => document.querySelector<HTMLElement>("[data-findings-screen]");
const cards = () => Array.from(screen()?.querySelectorAll<HTMLElement>("[data-finding]") ?? []);
const shownIds = () => cards().map((card) => card.dataset.finding);
const total = () => screen()?.querySelector<HTMLElement>("[data-findings-total]")?.dataset.findingsTotal;
const lastAsked = (state: { asked: FindingsFilter[] }) => state.asked[state.asked.length - 1];

function choose(selector: string, value: string) {
  const select = screen()!.querySelector<HTMLSelectElement>(`${selector} select, select${selector}`)!;
  select.value = value;
  select.dispatchEvent(new Event("change", { bubbles: true }));
}

async function open() {
  renderInApp(<FindingsScreen />);
  useFindingsStore.getState().openScreen();
  await waitFor(() => screen() !== null, "the findings screen");
}

let uninstallLayout: () => void;
beforeAll(() => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = false;
  uninstallLayout = installLayout();
});
afterAll(() => uninstallLayout());
beforeEach(() => {
  useMessageStore.setState(initialState, true);
  useLibraryStore.setState(initialLibrary, true);
  useFindingsStore.setState({ screenOpen: false, whose: "all" });
  window.history.replaceState(null, "", "/");
});
afterEach(() => {
  unmountApp();
  document.body.innerHTML = "";
  useMessageStore.getState().unloadExport();
  setArchiveStore(memoryArchives);
});

describe("the Findings screen", () => {
  it("is not there without a server", async () => {
    renderInApp(
      <>
        <FindingsButton />
        <FindingsScreen />
      </>,
    );
    useFindingsStore.getState().openScreen();
    await sleep(30);

    expect(document.querySelector("[data-findings-button]")).toBeNull();
    expect(screen()).toBeNull();
    expect((memoryArchives as ArchiveStore).findings).toBeUndefined();
  });

  it("opens from its button and lists the findings as the server orders them", async () => {
    const state = findings([
      finding(1, { severity: "high", category: "threat" }),
      finding(2),
      finding(3, { inLibrary: false, archiveId: null, link: null, conversationTitle: null }),
    ]);
    renderInApp(
      <>
        <FindingsButton />
        <FindingsScreen />
      </>,
    );
    await waitFor(() => document.querySelector("[data-findings-button]") !== null, "the button");
    document.querySelector<HTMLElement>("[data-findings-button]")!.click();
    await waitFor(() => cards().length === 3, "the findings");

    expect(shownIds()).toEqual(["1", "2", "3"]);
    expect(total()).toBe("3");
    expect(state.asked[0]).toMatchObject({ order: "severity", limit: 30 });

    const [first, , missing] = cards();
    expect(first.querySelector("[data-finding-severity]")!.textContent).toBe("High");
    expect(first.querySelector("[data-finding-category]")!.textContent).toBe("Threat");
    expect(first.querySelector("[data-finding-quote]")!.textContent).toContain("Made-up quote 1");
    expect(first.textContent).toContain("Made-up reason 1");
    expect(first.textContent).toContain("Made-up caveat 1");
    expect(first.textContent).toContain("Alice Example");
    expect(first.textContent).toContain("viber-analysis-1");
    expect(first.querySelector("[data-finding-open]")).not.toBeNull();
    // A message no archive has can't be opened, and says so
    expect(missing.querySelector("[data-finding-open]")).toBeNull();
    expect(missing.querySelector("[data-finding-missing]")).not.toBeNull();
    // It says whose opinion this is
    expect(screen()!.textContent).toContain("opinion");
  });

  it("shows a quote as text, whatever it holds", async () => {
    findings([finding(1, { quote: '<img src=x onerror="window.__pwned = 1"><b>bold</b>', reason: "<script>1</script>" })]);
    await open();
    await waitFor(() => cards().length === 1, "the finding");

    const quote = cards()[0].querySelector("[data-finding-quote]")!;
    expect(quote.textContent).toContain('<img src=x onerror="window.__pwned = 1"><b>bold</b>');
    expect(quote.querySelector("img, b")).toBeNull();
    expect(cards()[0].querySelector("script")).toBeNull();
  });

  it("asks the server again for every limit that is set", async () => {
    const state = findings([
      finding(1, { severity: "high", category: "threat" }),
      finding(2, { run: "skype-analysis-1", isOwner: true, severity: "medium", category: "direct_insult" }),
      finding(3),
    ]);
    await open();
    await waitFor(() => cards().length === 3, "the findings");

    choose("[data-findings-run]", "skype-analysis-1");
    await waitFor(() => shownIds().join() === "2", "the run's findings");
    expect(lastAsked(state)).toMatchObject({ run: "skype-analysis-1" });
    choose("[data-findings-run]", "");
    await waitFor(() => cards().length === 3, "every run again");

    // The categories offered are those that were counted
    const categories = Array.from(
      screen()!.querySelectorAll<HTMLOptionElement>("[data-findings-category] option, select[data-findings-category] option"),
    ).map((option) => option.value);
    expect(categories).toEqual(["", "threat", "direct_insult", "sarcasm"]);
    choose("[data-findings-category]", "threat");
    await waitFor(() => shownIds().join() === "1", "the category's findings");
    expect(lastAsked(state)).toMatchObject({ categories: ["threat"] });
    choose("[data-findings-category]", "");

    choose("[data-findings-whose]", "mine");
    await waitFor(() => shownIds().join() === "2", "the owner's own");
    expect(lastAsked(state).mine).toBe(true);
    choose("[data-findings-whose]", "others");
    await waitFor(() => shownIds().join() === "1,3", "other people's");
    expect(lastAsked(state).mine).toBe(false);
    choose("[data-findings-whose]", "all");

    choose("[data-findings-order]", "newest");
    await waitFor(() => lastAsked(state).order === "newest", "the order to be asked for");

    screen()!.querySelector<HTMLInputElement>('[data-findings-severity="high"] input, input[data-findings-severity="high"]')!.click();
    await waitFor(() => shownIds().join() === "1", "the severity's findings");
    expect(lastAsked(state)).toMatchObject({ severities: ["high"] });
    expect(total()).toBe("1");
  });

  it("shows more a page at a time", async () => {
    const state = findings(Array.from({ length: 70 }, (_, index) => finding(index + 1)));
    await open();
    await waitFor(() => cards().length === 30, "the first page");
    expect(total()).toBe("70");

    const more = () => screen()!.querySelector<HTMLElement>("[data-findings-more]");
    expect(more()!.textContent).toContain("40 left");
    more()!.click();
    await waitFor(() => cards().length === 60, "the second page");
    expect(lastAsked(state)).toMatchObject({ limit: 30, offset: 30 });
    more()!.click();
    await waitFor(() => cards().length === 70, "the rest");
    expect(more()).toBeNull();
    expect(new Set(shownIds()).size).toBe(70);
  });

  it("says how to get findings when there are none, and reads the folder again when asked", async () => {
    const state = findings([], []);
    await open();
    await waitFor(() => screen()!.querySelector("[data-findings-none]") !== null, "the note");
    expect(screen()!.textContent).toContain("CHATLENS_FINDINGS");
    expect(screen()!.querySelector("[data-findings-run]")).toBeNull();

    // An analysis has since been put in the folder
    state.all = [finding(1)];
    state.runs = RUNS;
    screen()!.querySelector<HTMLElement>("[data-findings-rescan]")!.click();
    await waitFor(() => cards().length === 1, "the new findings");
    expect(state.scans).toBe(1);
    expect(screen()!.querySelector("[data-findings-scanned]")!.textContent).toContain("1 read");
    expect(screen()!.querySelector("[data-findings-none]")).toBeNull();
  });

  it("says when no finding matches, and when the server can't be asked", async () => {
    const state = findings([finding(1)]);
    await open();
    await waitFor(() => cards().length === 1, "the finding");

    choose("[data-findings-whose]", "mine");
    await waitFor(() => screen()!.querySelector("[data-findings-empty]") !== null, "the empty note");
    expect(screen()!.querySelector("[data-findings-empty]")!.textContent).toContain("No finding matches");

    state.fails = new Error("The library server answered 502.");
    choose("[data-findings-whose]", "all");
    await waitFor(() => screen()!.textContent!.includes("answered 502"), "the error");
  });

  it("opens a finding's message: its archive first when another is on screen, and the link in the address", async () => {
    const state = findings([finding(1, { archiveId: "2", conversationId: "viber:10", messageId: "101" })]);
    await useMessageStore.getState().openArchive("1");
    state.opened.length = 0;
    await open();
    await waitFor(() => cards().length === 1, "the finding");
    // The link isn't looked for in the archive on screen, which doesn't have the chat
    const failedHere: string[] = [];
    const unsubscribe = useMessageStore.subscribe((now) => {
      if (now.archiveId === "1" && now.navigationError) failedHere.push(now.navigationError.kind);
    });

    try {
      cards()[0].querySelector<HTMLElement>("[data-finding-open]")!.click();
      await waitFor(() => screen() === null, "the screen to close");
      await waitFor(() => useMessageStore.getState().archiveId === "2", "the other archive");
      await waitFor(() => useMessageStore.getState().requestedDeepLink !== null, "the link");
      expect(state.opened).toEqual(["2"]);
      expect(useMessageStore.getState().requestedDeepLink).toEqual({ conversationId: "viber:10", messageId: "101" });
      expect(useMessageStore.getState().selectedConversationId).toBe("viber:10");
      expect(window.location.hash).toBe("#conversationId=viber%3A10&messageId=101");
      expect(failedHere).toEqual([]);
    } finally {
      unsubscribe();
    }
  });

  it("doesn't follow the link when the message's archive can't be opened", async () => {
    findings([finding(1, { archiveId: "2" })]);
    await useMessageStore.getState().openArchive("1");
    await open();
    await waitFor(() => cards().length === 1, "the finding");
    const store = getArchiveStore();
    store.openArchive = async () => {
      throw new Error("The library no longer has this.");
    };

    cards()[0].querySelector<HTMLElement>("[data-finding-open]")!.click();
    await waitFor(() => useMessageStore.getState().archiveError !== null, "the archive's error");
    await sleep(30);
    expect(useMessageStore.getState().archiveId).toBe("1");
    expect(useMessageStore.getState().requestedDeepLink).toBeNull();
    expect(useMessageStore.getState().navigationError).toBeNull();
    expect(window.location.hash).toBe("");
  });

  it("keeps the error when the folder can't be read again", async () => {
    const state = findings([finding(1)]);
    await open();
    await waitFor(() => cards().length === 1, "the finding");
    const asked = state.asked.length;

    state.scanFails = new Error("The findings couldn't be read. Nothing was changed.");
    screen()!.querySelector<HTMLElement>("[data-findings-rescan]")!.click();
    await waitFor(() => screen()!.textContent!.includes("Nothing was changed"), "the error");
    await sleep(50);
    expect(screen()!.textContent).toContain("Nothing was changed");
    expect(screen()!.querySelector("[data-findings-scanned]")).toBeNull();
    expect(state.asked.length).toBe(asked);
    expect(screen()!.querySelector<HTMLButtonElement>("[data-findings-rescan]")!.disabled).toBe(false);
  });

  it("lets go of an analysis that is gone from the folder", async () => {
    const state = findings([finding(1), finding(2, { run: "skype-analysis-1" })]);
    await open();
    await waitFor(() => cards().length === 2, "the findings");
    choose("[data-findings-run]", "skype-analysis-1");
    await waitFor(() => shownIds().join() === "2", "the run's findings");

    // Its folder is removed, and the folder read again
    state.all = [finding(1)];
    state.runs = [RUNS[0]];
    state.scan = { available: true, imported: [], unchanged: 1, removed: ["skype-analysis-1"], problems: [] };
    screen()!.querySelector<HTMLElement>("[data-findings-rescan]")!.click();
    await waitFor(() => shownIds().join() === "1", "every run's findings");
    expect(lastAsked(state).run).toBeUndefined();
    expect(screen()!.querySelector<HTMLSelectElement>("select[data-findings-run], [data-findings-run] select")!.value).toBe("");
  });

  it("stays in the archive on screen when that is where the message is", async () => {
    const state = findings([finding(1)]);
    await useMessageStore.getState().openArchive("1");
    state.opened.length = 0;
    await open();
    await waitFor(() => cards().length === 1, "the finding");

    cards()[0].querySelector<HTMLElement>("[data-finding-open]")!.click();
    await waitFor(() => screen() === null, "the screen to close");
    expect(state.opened).toEqual([]);
    expect(useMessageStore.getState().requestedDeepLink).toEqual({ conversationId: "viber:10", messageId: "101" });
  });
});

describe("the server backend's findings", () => {
  it("asks the API with the limits as it takes them, and its own header to read the folder again", async () => {
    const requests: { url: string; method: string; headers: Record<string, string> }[] = [];
    const store = new ServerArchiveStore("/api/", async (input, init) => {
      requests.push({
        url: input,
        method: init?.method ?? "GET",
        headers: Object.fromEntries(new Headers(init?.headers).entries()),
      });
      const body = input.includes("/runs") ? { runs: RUNS } : input.includes("/scan") ? { available: true } : { total: 0 };
      return new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });
    });

    await store.findings.list();
    await store.findings.list({
      run: "viber analysis/1",
      severities: ["high", "medium"],
      categories: ["threat"],
      mine: false,
      query: "  λόγια & more ",
      order: "newest",
      limit: 30,
      offset: 60,
    });
    expect(await store.findings.runs()).toEqual(RUNS);
    await store.findings.rescan();

    expect(requests.map((request) => request.url)).toEqual([
      "/api/findings",
      "/api/findings?run=viber+analysis%2F1&severity=high%2Cmedium&category=threat&mine=false&q=%CE%BB%CF%8C%CE%B3%CE%B9%CE%B1+%26+more&order=newest&limit=30&offset=60",
      "/api/findings/runs",
      "/api/findings/scan",
    ]);
    expect(requests[3]).toMatchObject({ method: "POST", headers: { "x-chatlens": "1" } });
  });
});

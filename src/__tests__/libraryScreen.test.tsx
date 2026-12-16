import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { LibraryScreen } from "../components/Layout/LibraryScreen";
import { LibraryButton, LibraryNotice } from "../components/Layout/LibraryStart";
import {
  ServerArchiveStore,
  memoryArchives,
  setArchiveStore,
  type ArchiveDetails,
  type ArchiveStore,
  type ConversationSummary,
  type ImportPreview,
  type ImportResult,
  type LibraryManager,
  type SourceFolder,
} from "../storage";
import { useLibraryStore } from "../store/libraryStore";
import { useMessageStore } from "../store/messageStore";
import { fakeLibrary } from "./fixtures/fakeLibrary";
import { installLayout } from "./fixtures/layout";
import { renderInApp, unmountApp, waitFor } from "./fixtures/renderApp";
import { createSyntheticExport } from "./fixtures/syntheticExport";

// The Library screen against a made-up library: what it shows, and what it asks the
// server to do. The server's own behaviour is tested in server/__tests__/import.test.ts.

const initialState = useMessageStore.getState();
const initialLibrary = useLibraryStore.getState();
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const SKYPE_EXPORT = { path: "2024-12-31", name: "2024-12-31", modifiedAt: "2025-01-02T10:00:00.000Z", sizeBytes: 4_200_000 };
const VIBER_EXPORT = { path: "phone", name: "phone", modifiedAt: "2025-02-01T10:00:00.000Z", sizeBytes: 900_000 };

const archive = (id: string, label: string, source: "skype" | "viber" = "skype"): ArchiveDetails => ({
  id,
  source,
  ownerId: "owner",
  exportedAt: "2024-12-31T00:00:00.000Z",
  label,
  conversations: 3,
  messages: 1234,
  mediaFiles: 5,
  imports: [
    { id: 1, sourcePath: "2024-12-31", exportStamp: "2024-12-31T00:00:00.000Z", importedAt: "2025-01-02T10:00:00.000Z", added: 1234, updated: 0, unchanged: 0, keptMissing: 0, conflicting: 0 },
  ],
});

const sources = (skype = [SKYPE_EXPORT], viber = [VIBER_EXPORT]): SourceFolder[] => [
  { source: "skype", configured: true, available: true, supported: true, exports: skype },
  { source: "viber", configured: true, available: true, supported: true, exports: viber },
  { source: "gmail", configured: true, available: true, supported: false, exports: [] },
];

const previewOf = (action: ImportPreview["action"], extra: Partial<ImportPreview> = {}): ImportPreview => ({
  source: "viber",
  path: "phone",
  label: "Viber · Me Synthetic",
  exportedAt: "2025-01-01T00:00:00Z",
  conversations: 3,
  messages: 40,
  mediaFiles: 7,
  action,
  token: `token-for-${action}`,
  ...extra,
});

/** A library the test scripts: what it holds, what an import would do, and what was asked of it. */
function library(start: { archives?: ArchiveDetails[]; sources?: SourceFolder[] } = {}) {
  const state = {
    archives: start.archives ?? [],
    sources: start.sources ?? sources(),
    preview: previewOf("new") as ImportPreview | Error,
    result: null as ImportResult | Error | null,
    calls: [] as string[],
    /** The preview token each import was asked with. */
    tokens: [] as string[],
    /** Holds an import back until the test lets it finish. */
    release: null as (() => void) | null,
    hold: false,
    /** What every archive is opened with. */
    conversations: [] as ConversationSummary[],
    /** Makes listing the archives fail, as a server that went away would. */
    listFails: false,
  };
  const manager: LibraryManager = {
    overview: async () => {
      state.calls.push("overview");
      return { archives: state.archives, sources: state.sources };
    },
    previewImport: async (source, path) => {
      state.calls.push(`preview ${source} ${path}`);
      if (state.preview instanceof Error) throw state.preview;
      return state.preview;
    },
    runImport: async ({ source, path, token }, options) => {
      state.calls.push(`import ${source} ${path}${options?.separate ? " separate" : ""}`);
      state.tokens.push(token);
      if (state.hold) await new Promise<void>((resolve) => (state.release = resolve));
      if (state.result instanceof Error) throw state.result;
      const result = state.result ?? {
        action: "new" as const,
        archive: { id: "9", source, ownerId: "owner", exportedAt: "", label: "Viber · Me Synthetic" },
      };
      if (!state.archives.some((a) => a.id === result.archive.id)) {
        state.archives = [...state.archives, archive(result.archive.id, result.archive.label ?? "", source)];
      }
      return result;
    },
    removeArchive: async (archiveId) => {
      state.calls.push(`remove ${archiveId}`);
      state.archives = state.archives.filter((a) => a.id !== archiveId);
    },
  };
  const opened: string[] = [];
  const backend: ArchiveStore = {
    kind: "server",
    listArchives: async () => {
      if (state.listFails) throw new Error("The library server answered 502.");
      return state.archives;
    },
    openArchive: async (archiveId) => {
      opened.push(archiveId);
      const found = state.archives.find((a) => a.id === archiveId);
      if (!found) throw new Error("The library no longer has this.");
      return { archive: found, people: {}, conversations: state.conversations };
    },
    loadConversation: async () => ({ messages: [] }),
    media: () => undefined,
    release: () => {},
    library: manager,
    avatars: memoryArchives.avatars,
  };
  setArchiveStore(backend);
  useLibraryStore.setState({ available: true, status: "ready", archives: state.archives });
  return { state, opened };
}

const screen = () => document.querySelector<HTMLElement>("[data-library-screen]");
const text = () => screen()?.textContent ?? "";
const button = (label: string, within: ParentNode | null = screen()) =>
  Array.from(within?.querySelectorAll("button") ?? []).find((b) => b.textContent?.trim() === label);
const exportRow = (path: string) => screen()?.querySelector<HTMLElement>(`[data-library-export="${path}"]`) ?? null;
const archiveRow = (id: string) => screen()?.querySelector<HTMLElement>(`[data-library-archive="${id}"]`) ?? null;

async function open() {
  renderInApp(<LibraryScreen />);
  useLibraryStore.getState().openScreen();
  await waitFor(() => screen() !== null && screen()!.querySelector("[data-library-source]") !== null, "the library screen");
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
  window.history.replaceState(null, "", "/");
});
afterEach(() => {
  unmountApp();
  document.body.innerHTML = "";
  useMessageStore.getState().unloadExport();
  setArchiveStore(memoryArchives);
});

describe("the Library screen", () => {
  it("is not there without a server", async () => {
    renderInApp(
      <>
        <LibraryButton />
        <LibraryScreen />
      </>,
    );
    useLibraryStore.getState().openScreen();
    await sleep(30);

    expect(document.querySelector("[data-library-button]")).toBeNull();
    expect(screen()).toBeNull();
  });

  it("opens from its button, and from the note of an empty library", async () => {
    library();
    renderInApp(
      <>
        <LibraryButton />
        <LibraryNotice />
        <LibraryScreen />
      </>,
    );
    await waitFor(() => document.querySelector("[data-library-button]") !== null, "the button");

    document.querySelector<HTMLElement>("[data-library-button]")!.click();
    await waitFor(() => screen() !== null, "the screen");
    useLibraryStore.getState().closeScreen();
    await waitFor(() => screen() === null, "the screen to close");

    button("Open the library", document.querySelector("[data-library-empty]"))!.click();
    await waitFor(() => screen() !== null, "the screen again");
  });

  it("lists the archives with their history, and what each source folder holds", async () => {
    library({ archives: [archive("1", "Skype · synthetic · 2024-12-31")] });
    await open();

    expect(archiveRow("1")!.textContent).toContain("Skype · synthetic · 2024-12-31");
    expect(archiveRow("1")!.textContent).toContain("3 conversations, 1,234 messages, 5 media files");
    expect(archiveRow("1")!.querySelector("[data-import-log]")!.textContent).toContain("+1,234");
    expect(exportRow("2024-12-31")!.textContent).toContain("4.0 MB");
    expect(exportRow("phone")).not.toBeNull();
    // Gmail's folder is shown, and nothing in it is offered
    const gmail = screen()!.querySelector('[data-library-source="gmail"]')!;
    expect(gmail.textContent).toContain("Not supported yet");
    expect(gmail.querySelector("button")).toBeNull();
  });

  it("says why a source folder offers nothing", async () => {
    library({
      sources: [
        { source: "skype", configured: false, available: false, supported: true, exports: [] },
        { source: "viber", configured: true, available: false, supported: true, exports: [] },
        { source: "gmail", configured: false, available: false, supported: false, exports: [] },
      ],
    });
    await open();

    expect(screen()!.querySelector('[data-library-source="skype"]')!.textContent).toContain("no folder");
    expect(screen()!.querySelector('[data-library-source="viber"]')!.textContent).toContain("isn't there");
    expect(text()).toContain("Nothing has been imported yet.");
  });

  it("lists the folders again on Rescan", async () => {
    const { state } = library({ sources: sources([], []) });
    await open();
    expect(exportRow("phone")).toBeNull();

    state.sources = sources();
    button("Rescan")!.click();

    await waitFor(() => exportRow("phone") !== null, "the export found by the rescan");
  });
});

describe("importing from the Library screen", () => {
  it("says what the import will do, and does nothing until it is confirmed", async () => {
    const { state, opened } = library();
    await open();

    button("Import", exportRow("phone"))!.click();
    await waitFor(() => screen()!.querySelector('[data-import-preview="new"]') !== null, "the preview");

    expect(text()).toContain("Viber · Me Synthetic");
    expect(text()).toContain("3 conversations, 40 messages, 7 media files");
    expect(text()).toContain("stored as a new archive");
    expect(state.calls.filter((c) => c.startsWith("import"))).toEqual([]);

    button("Import", screen()!.querySelector("[data-import-preview]"))!.click();
    await waitFor(() => screen()!.querySelector('[data-import-done="new"]') !== null, "the result");

    expect(state.calls).toContain("import viber phone");
    // The new archive is listed, here and in the picker's list
    expect(archiveRow("9")).not.toBeNull();
    expect(useLibraryStore.getState().archives.map((a) => a.id)).toEqual(["9"]);

    button("Open it")!.click();
    await waitFor(() => opened.includes("9"), "the archive to open");
    expect(useLibraryStore.getState().screenOpen).toBe(false);
  });

  it("can be called off at the preview", async () => {
    const { state } = library();
    await open();
    button("Import", exportRow("phone"))!.click();
    await waitFor(() => screen()!.querySelector("[data-import-preview]") !== null, "the preview");

    button("Cancel")!.click();
    await waitFor(() => screen()!.querySelector("[data-import-preview]") === null, "the preview to go");

    expect(state.calls.filter((c) => c.startsWith("import"))).toEqual([]);
  });

  it("shows what a merge will add, change and keep before it is confirmed", async () => {
    const { state } = library({ archives: [archive("4", "Viber · Me Synthetic", "viber")] });
    const counts = { added: 12, updated: 3, unchanged: 25, keptMissing: 2, conflicting: 0 };
    state.preview = previewOf("merge", { archiveId: "4", counts });
    state.result = { action: "merge", archive: archive("4", "Viber · Me Synthetic", "viber"), counts };
    await open();

    button("Import", exportRow("phone"))!.click();
    await waitFor(() => screen()!.querySelector('[data-import-preview="merge"]') !== null, "the preview");

    const line = screen()!.querySelector("[data-import-counts]")!.textContent;
    expect(line).toBe("12 new messages, 3 updated, 25 unchanged, 2 kept though no longer in the export.");

    button("Add to the archive")!.click();
    await waitFor(() => screen()!.querySelector('[data-import-done="merge"]') !== null, "the result");
    expect(screen()!.querySelector("[data-import-done] [data-import-counts]")!.textContent).toContain("12 new messages");
  });

  it("offers nothing to do for an export that is already in the library", async () => {
    const { state, opened } = library({ archives: [archive("1", "Skype · synthetic")] });
    state.preview = previewOf("already-imported", { source: "skype", path: "2024-12-31", archiveId: "1" });
    await open();

    button("Import", exportRow("2024-12-31"))!.click();
    await waitFor(() => screen()!.querySelector('[data-import-preview="already-imported"]') !== null, "the preview");

    expect(text()).toContain("already in the library");
    expect(screen()!.querySelector("[data-import-confirm]")).toBeNull();
    button("Open it")!.click();
    await waitFor(() => opened.includes("1"), "the archive to open");
  });

  it("explains a refused merge, and stores the export apart only if asked", async () => {
    const { state } = library({ archives: [archive("4", "Viber · Me Synthetic", "viber")] });
    state.preview = previewOf("refused", { archiveId: "4", refusal: { reason: "renumbered", overlapping: 40, mismatched: 40 } });
    await open();

    button("Import", exportRow("phone"))!.click();
    await waitFor(() => screen()!.querySelector('[data-import-preview="refused"]') !== null, "the preview");

    expect(text()).toContain("40 of the 40 messages both have carry different times");
    expect(button("Add to the archive")).toBeUndefined();
    expect(state.calls.filter((c) => c.startsWith("import"))).toEqual([]);

    button("Store as a separate archive")!.click();
    await waitFor(() => screen()!.querySelector("[data-import-done]") !== null, "the result");
    expect(state.calls).toContain("import viber phone separate");
  });

  it("shows that an import is running, and lets nothing else start meanwhile", async () => {
    const { state } = library({ archives: [archive("1", "Skype · synthetic")] });
    state.hold = true;
    await open();
    button("Import", exportRow("phone"))!.click();
    await waitFor(() => button("Import", screen()!.querySelector("[data-import-preview]")) !== undefined, "the preview");

    button("Import", screen()!.querySelector("[data-import-preview]"))!.click();
    await waitFor(() => screen()!.querySelector('[data-import-busy="importing"]') !== null, "the progress");

    expect(button("Import", exportRow("2024-12-31"))!.disabled).toBe(true);
    expect(button("Remove", archiveRow("1"))!.disabled).toBe(true);
    expect(button("Rescan")!.disabled).toBe(true);

    state.release!();
    await waitFor(() => screen()!.querySelector("[data-import-done]") !== null, "the result");
    expect(button("Import", exportRow("2024-12-31"))!.disabled).toBe(false);
  });

  it("says in the server's words why an export couldn't be read or imported", async () => {
    const { state } = library();
    state.preview = new Error("messages.json is not a Skype export.");
    await open();

    button("Import", exportRow("2024-12-31"))!.click();
    await waitFor(() => screen()!.querySelector("[data-import-failed]") !== null, "the failure");
    expect(text()).toContain("messages.json is not a Skype export.");

    button("Close")!.click();
    state.preview = previewOf("new");
    state.result = new Error("Another import is running. Try again when it has finished.");
    button("Import", exportRow("phone"))!.click();
    await waitFor(() => screen()!.querySelector("[data-import-confirm]") !== null, "the preview");
    screen()!.querySelector<HTMLElement>("[data-import-confirm]")!.click();
    await waitFor(() => screen()!.querySelector("[data-import-failed]") !== null, "the second failure");
    expect(text()).toContain("Another import is running");
  });
});

describe("an import and what was previewed", () => {
  it("asks for the import with the token of the preview the user confirmed", async () => {
    const { state } = library();
    state.preview = previewOf("new", { token: "the-preview-the-user-saw" });
    await open();
    button("Import", exportRow("phone"))!.click();
    await waitFor(() => screen()!.querySelector("[data-import-confirm]") !== null, "the preview");

    screen()!.querySelector<HTMLElement>("[data-import-confirm]")!.click();
    await waitFor(() => screen()!.querySelector("[data-import-done]") !== null, "the result");

    expect(state.tokens).toEqual(["the-preview-the-user-saw"]);
  });

  it("says so when things changed since the preview, and imports only after a new one", async () => {
    const { state } = library();
    state.result = new Error("The export or the library has changed since this import was previewed. Nothing was changed. Look at the preview again before importing.");
    await open();
    button("Import", exportRow("phone"))!.click();
    await waitFor(() => screen()!.querySelector("[data-import-confirm]") !== null, "the preview");
    screen()!.querySelector<HTMLElement>("[data-import-confirm]")!.click();
    await waitFor(() => screen()!.querySelector("[data-import-failed]") !== null, "the refusal");

    expect(text()).toContain("has changed since this import was previewed");
    expect(screen()!.querySelector("[data-import-confirm]")).toBeNull();

    // Importing again starts from a preview again
    button("Close")!.click();
    state.result = null;
    state.preview = previewOf("new", { token: "a-fresh-preview" });
    button("Import", exportRow("phone"))!.click();
    await waitFor(() => screen()!.querySelector("[data-import-confirm]") !== null, "the new preview");
    screen()!.querySelector<HTMLElement>("[data-import-confirm]")!.click();
    await waitFor(() => screen()!.querySelector("[data-import-done]") !== null, "the result");
    expect(state.tokens).toEqual(["token-for-new", "a-fresh-preview"]);
  });

  it("explains an export that is older than the archive, or can't be dated", async () => {
    const { state } = library({ archives: [archive("4", "Viber · Me Synthetic", "viber")] });
    state.preview = previewOf("refused", {
      archiveId: "4",
      refusal: { reason: "older", exportedAt: "2025-10-01T00:00:00Z", archiveExportedAt: "2025-12-01T00:00:00Z" },
    });
    await open();
    button("Import", exportRow("phone"))!.click();
    await waitFor(() => screen()!.querySelector('[data-import-preview="refused"]') !== null, "the preview");

    expect(text()).toContain("This export is older than the archive");
    expect(text()).toContain("older versions of messages, names and files over newer ones");
    expect(button("Add to the archive")).toBeUndefined();
    expect(button("Store as a separate archive")).toBeDefined();

    button("Cancel")!.click();
    state.preview = previewOf("refused", { archiveId: "4", refusal: { reason: "undated" } });
    button("Import", exportRow("phone"))!.click();
    await waitFor(() => text().includes("It can't be told which is newer"), "the other explanation");
    expect(state.calls.filter((c) => c.startsWith("import"))).toEqual([]);
  });

  it("says how many messages were left alone because the export times them differently", async () => {
    const { state } = library({ archives: [archive("4", "Viber · Me Synthetic", "viber")] });
    state.preview = previewOf("merge", {
      archiveId: "4",
      counts: { added: 1, updated: 0, unchanged: 30, keptMissing: 0, conflicting: 2 },
    });
    await open();
    button("Import", exportRow("phone"))!.click();
    await waitFor(() => screen()!.querySelector("[data-import-counts]") !== null, "the preview");

    expect(screen()!.querySelector("[data-import-counts]")!.textContent).toContain(
      "2 left as they are because the export gives them another time",
    );
  });
});

describe("an import into the archive on screen", () => {
  const summary = (id: string, lastActivity: string): ConversationSummary => ({
    id,
    title: id,
    lastActivity,
    messageCount: 3,
    preview: "",
  });

  it("reads the archive again, and stays on the conversation that was open", async () => {
    const { state, opened } = library({ archives: [archive("4", "Viber · Me Synthetic", "viber")] });
    state.conversations = [summary("viber:10", "2025-01-02T00:00:00Z"), summary("viber:20", "2025-01-01T00:00:00Z")];
    await useMessageStore.getState().openArchive("4");
    // Not the conversation the archive opens on
    useMessageStore.getState().selectConversation("viber:20");
    const revision = useMessageStore.getState().archiveRevision;
    const counts = { added: 5, updated: 0, unchanged: 3, keptMissing: 0, conflicting: 0 };
    state.preview = previewOf("merge", { archiveId: "4", counts });
    state.result = { action: "merge", archive: archive("4", "Viber · Me Synthetic", "viber"), counts };
    // The import brought a conversation and more messages
    await open();
    button("Import", exportRow("phone"))!.click();
    await waitFor(() => button("Add to the archive") !== undefined, "the preview");
    state.conversations = [...state.conversations, summary("viber:30", "2025-01-03T00:00:00Z")];

    button("Add to the archive")!.click();
    await waitFor(() => screen()!.querySelector('[data-import-done="merge"]') !== null, "the result");
    await waitFor(() => opened.length === 2, "the archive to be read again");

    const now = useMessageStore.getState();
    expect(opened).toEqual(["4", "4"]);
    expect(now.archiveId).toBe("4");
    // What was worked out from the earlier reading is dropped
    expect(now.archiveRevision).toBeGreaterThan(revision);
    expect(now.conversations.map((c) => c.id)).toContain("viber:30");
    await waitFor(() => useMessageStore.getState().selectedConversationId === "viber:20", "the open conversation");
  });

  it("leaves another archive on screen alone", async () => {
    const { state, opened } = library({
      archives: [archive("1", "Skype · synthetic"), archive("4", "Viber · Me Synthetic", "viber")],
    });
    await useMessageStore.getState().openArchive("1");
    const counts = { added: 5, updated: 0, unchanged: 3, keptMissing: 0, conflicting: 0 };
    state.preview = previewOf("merge", { archiveId: "4", counts });
    state.result = { action: "merge", archive: archive("4", "Viber · Me Synthetic", "viber"), counts };
    await open();

    button("Import", exportRow("phone"))!.click();
    await waitFor(() => button("Add to the archive") !== undefined, "the preview");
    button("Add to the archive")!.click();
    await waitFor(() => screen()!.querySelector('[data-import-done="merge"]') !== null, "the result");
    await sleep(40);

    expect(opened).toEqual(["1"]);
    expect(useMessageStore.getState().archiveId).toBe("1");
  });

  it("still says the import worked when the screen can't be brought up to date after it", async () => {
    const { state } = library();
    await open();
    button("Import", exportRow("phone"))!.click();
    await waitFor(() => screen()!.querySelector("[data-import-confirm]") !== null, "the preview");
    // The server goes away right after doing the import
    state.listFails = true;

    screen()!.querySelector<HTMLElement>("[data-import-confirm]")!.click();
    await waitFor(() => text().includes("couldn't be brought up to date"), "the note about the screen");

    expect(screen()!.querySelector('[data-import-done="new"]')).not.toBeNull();
    expect(screen()!.querySelector("[data-import-failed]")).toBeNull();
    expect(text()).toContain("The change was made");
  });
});

describe("removing an archive from the Library screen", () => {
  it("asks first, and removes nothing if the user keeps it", async () => {
    const { state } = library({ archives: [archive("1", "Skype · synthetic")] });
    await open();

    button("Remove", archiveRow("1"))!.click();
    await waitFor(() => screen()!.querySelector("[data-remove-confirm]") !== null, "the question");
    expect(screen()!.querySelector("[data-remove-confirm]")!.textContent).toContain("Remove Skype · synthetic?");
    expect(screen()!.querySelector("[data-remove-confirm]")!.textContent).toContain("is not touched");

    button("Keep it")!.click();
    await waitFor(() => screen()!.querySelector("[data-remove-confirm]") === null, "the question to go");

    expect(state.calls.filter((c) => c.startsWith("remove"))).toEqual([]);
    expect(archiveRow("1")).not.toBeNull();
  });

  it("removes it once confirmed, and shows another archive in its place", async () => {
    const { state, opened } = library({
      archives: [archive("1", "Skype · synthetic"), archive("2", "Viber · synthetic", "viber")],
    });
    await useMessageStore.getState().openArchive("1");
    await open();

    button("Remove", archiveRow("1"))!.click();
    await waitFor(() => button("Remove it") !== undefined, "the question");
    button("Remove it")!.click();

    await waitFor(() => archiveRow("1") === null, "the archive to go");
    expect(state.calls).toContain("remove 1");
    expect(archiveRow("2")).not.toBeNull();
    // It was on screen: the other archive takes its place
    await waitFor(() => useMessageStore.getState().archiveId === "2", "the other archive");
    expect(opened).toEqual(["1", "2"]);
    expect(useLibraryStore.getState().archives.map((a) => a.id)).toEqual(["2"]);
  });

  it("leaves the upload screen when the last archive is removed", async () => {
    library({ archives: [archive("1", "Skype · synthetic")] });
    await useMessageStore.getState().openArchive("1");
    await open();

    button("Remove", archiveRow("1"))!.click();
    await waitFor(() => button("Remove it") !== undefined, "the question");
    button("Remove it")!.click();

    await waitFor(() => useMessageStore.getState().exportData === null, "the archive to leave the screen");
    expect(useMessageStore.getState().archiveId).toBeNull();
    expect(useLibraryStore.getState().archives).toEqual([]);
  });

  it("leaves an upload on screen alone when an archive is removed", async () => {
    library({ archives: [archive("1", "Skype · synthetic")] });
    useMessageStore.getState().setExportData(createSyntheticExport(20).chatExport);
    const upload = useMessageStore.getState().archiveId;
    await open();

    button("Remove", archiveRow("1"))!.click();
    await waitFor(() => button("Remove it") !== undefined, "the question");
    button("Remove it")!.click();
    await waitFor(() => archiveRow("1") === null, "the archive to go");

    expect(useMessageStore.getState().archiveId).toBe(upload);
  });
});

describe("what the server backend asks the server", () => {
  it("sends the app's own header with every change, and reads the server's refusals", async () => {
    const asked: { url: string; method: string; headers: Record<string, string>; body: unknown }[] = [];
    let answer = () => new Response(JSON.stringify({ action: "new", archive: { id: "3" } }));
    const backend = new ServerArchiveStore("/api/", async (input, init) => {
      asked.push({
        url: input,
        method: init?.method ?? "GET",
        headers: (init?.headers ?? {}) as Record<string, string>,
        body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
      });
      return answer();
    });
    const manager = backend.library;

    await manager.previewImport("viber", "phone");
    await manager.runImport(previewOf("refused", { token: "t1" }), { separate: true });
    await manager.runImport(previewOf("new", { source: "skype", path: "2024", token: "t2" }));
    await manager.removeArchive("3");

    expect(asked.map((a) => `${a.method} ${a.url}`)).toEqual([
      "POST /api/imports/preview",
      "POST /api/imports",
      "POST /api/imports",
      "DELETE /api/archives/3",
    ]);
    expect(asked.every((a) => a.headers["X-ChatLens"] === "1")).toBe(true);
    expect(asked[0].headers["Content-Type"]).toBe("application/json");
    expect(asked[0].body).toEqual({ source: "viber", path: "phone" });
    expect(asked[1].body).toEqual({ source: "viber", path: "phone", token: "t1", separate: true });
    expect(asked[2].body).toEqual({ source: "skype", path: "2024", token: "t2", separate: false });
    expect(asked[3].body).toBeUndefined();

    answer = () => new Response(JSON.stringify({ error: "Another import is running." }), { status: 409 });
    await expect(manager.runImport(previewOf("new"))).rejects.toThrow("Another import is running.");
    answer = () => new Response("gateway down", { status: 502 });
    await expect(manager.overview()).rejects.toThrow(/answered 502/);
    await expect(manager.removeArchive("memory:1")).rejects.toThrow(/is an upload/);
  });

  it("has nothing to manage for uploads", () => {
    expect((memoryArchives as ArchiveStore).library).toBeUndefined();
    expect(fakeLibrary([]).store.library).toBeDefined();
  });
});

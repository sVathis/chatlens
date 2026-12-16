import { useState } from "react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { MediaViewer } from "../components/Message/MediaViewer";
import type { MediaFiles, RemoteMediaFile } from "../model/chat";
import { memoryArchives, setArchiveStore, type ArchiveStore } from "../storage";
import { useMessageStore } from "../store/messageStore";
import { installLayout } from "./fixtures/layout";
import { renderInApp, unmountApp, waitFor } from "./fixtures/renderApp";

// With a server library a file takes as long as the network does, so the answer for a file
// the viewer has already left can arrive after the one it is on now.

const initialState = useMessageStore.getState();
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const scrollIntoView = Element.prototype.scrollIntoView;
const revokeObjectURL = URL.revokeObjectURL;
const ARCHIVE = "7";

/** Something to wait on until the test lets it through. */
function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { opened, open };
}

/** Skype's files for a picture: metadata that is only read once `ready` is, and the picture. */
function picture(id: string, ready: Promise<void> = Promise.resolve()): Record<string, RemoteMediaFile> {
  return {
    [`${id}.json`]: {
      url: `/media/${id}.json`,
      text: async () => {
        await ready;
        return JSON.stringify({ filename: `${id}.png` });
      },
    },
    [`${id}.1.png`]: { url: `/media/${id}`, text: async () => "" },
  };
}

function serve(entries: Record<string, RemoteMediaFile>) {
  const files: MediaFiles = { has: (key) => key in entries, get: (key) => entries[key] };
  const notHere = () => Promise.reject(new Error("not used"));
  const backend: ArchiveStore = {
    kind: "server",
    listArchives: async () => [],
    openArchive: notHere,
    loadConversation: notHere,
    release: () => {},
    media: (archiveId) => (archiveId === ARCHIVE ? files : undefined),
    avatars: memoryArchives.avatars,
  };
  setArchiveStore(backend);
  useMessageStore.setState({ archiveId: ARCHIVE });
}

let show: (mediaId: string | null) => void;
/** The viewer on one file at a time, as the gallery drives it; null closes it. */
function Viewer({ first }: { first: string }) {
  const [mediaId, setMediaId] = useState<string | null>(first);
  show = setMediaId;
  return mediaId === null ? null : <MediaViewer opened onClose={() => {}} mediaId={mediaId} />;
}

const shown = () =>
  Array.from(document.querySelectorAll<HTMLImageElement>('[role="dialog"] img')).map((img) =>
    img.getAttribute("src"),
  );
const text = () => document.querySelector('[role="dialog"]')?.textContent ?? "";

let uninstallLayout: () => void;

beforeAll(() => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = false;
  uninstallLayout = installLayout();
  Element.prototype.scrollIntoView = () => {};
  // jsdom has none; letting go of a server file's URL does nothing anyway
  URL.revokeObjectURL = () => {};
});
afterAll(() => {
  uninstallLayout();
  URL.revokeObjectURL = revokeObjectURL;
  Element.prototype.scrollIntoView = scrollIntoView;
});
beforeEach(() => {
  useMessageStore.setState(initialState, true);
});
afterEach(() => {
  unmountApp();
  document.body.innerHTML = "";
  setArchiveStore(memoryArchives);
});

describe("the media viewer, when a file arrives late", () => {
  it("keeps showing the file it is on, not one it has left", async () => {
    const slow = gate();
    serve({ ...picture("first", slow.opened), ...picture("second") });
    renderInApp(<Viewer first="first" />);
    await waitFor(() => document.querySelector('[role="dialog"]') !== null, "the viewer");

    show("second");
    await waitFor(() => shown().includes("/media/second"), "the second picture");

    // Only now does the first file's answer arrive
    slow.open();
    await sleep(60);

    expect(shown()).toEqual(["/media/second"]);
    expect(text()).toContain("second.png");
    expect(text()).not.toContain("first.png");
  });

  it("shows the file it came back to, whichever answer is last", async () => {
    const slow = gate();
    serve({ ...picture("first"), ...picture("second", slow.opened) });
    renderInApp(<Viewer first="first" />);
    await waitFor(() => shown().includes("/media/first"), "the first picture");

    show("second");
    await sleep(20);
    show("first");
    await waitFor(() => shown().includes("/media/first"), "the first picture again");
    slow.open();
    await sleep(60);

    expect(shown()).toEqual(["/media/first"]);
    expect(text()).toContain("first.png");
    expect(text()).not.toContain("second.png");
  });

  it("doesn't keep the previous file's name on a file that has none", async () => {
    const entries = picture("second");
    delete entries["second.json"];
    serve({ ...picture("first"), ...entries });
    renderInApp(<Viewer first="first" />);
    await waitFor(() => text().includes("first.png"), "the first picture's name");

    show("second");
    await waitFor(() => shown().includes("/media/second"), "the second picture");

    expect(text()).not.toContain("first.png");
  });

  it("shows nothing from a file that arrives after the viewer closed", async () => {
    const slow = gate();
    serve(picture("first", slow.opened));
    renderInApp(<Viewer first="first" />);
    await waitFor(() => document.querySelector('[role="dialog"]') !== null, "the viewer");

    show(null);
    await waitFor(() => document.querySelector('[role="dialog"]') === null, "the viewer to close");
    slow.open();
    await sleep(60);

    expect(shown()).toEqual([]);
  });
});

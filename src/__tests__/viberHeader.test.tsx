import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MessageHeader } from "../components/Message/MessageHeader";
import { viberSource } from "../sources/viber";
import type { ViberExport } from "../sources/viber/types";
import type { ChatExport } from "../model/chat";
import { useMessageStore } from "../store/messageStore";
import { installLayout } from "./fixtures/layout";
import { renderInApp, unmountApp, waitFor } from "./fixtures/renderApp";
import sample from "./fixtures/viberSample.json";

const initialState = useMessageStore.getState();
let uninstallLayout: () => void;

beforeAll(() => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = false;
  uninstallLayout = installLayout();
});
afterAll(() => uninstallLayout());
beforeEach(() => {
  useMessageStore.setState(initialState, true);
});
afterEach(unmountApp);

const viberExport = (): ChatExport => viberSource.fromJson(structuredClone(sample) as unknown as ViberExport);

/** Every function the header can be given, each a spy. */
function handlers() {
  return {
    onRoleSwap: vi.fn(),
    onMediaGallery: vi.fn(),
    onSearchToggle: vi.fn(),
    onLoadAll: vi.fn(),
  };
}

type Extra = Partial<Parameters<typeof MessageHeader>[0]>;

/** The header with everything on show, in the look of `source` (none: the default look). */
async function renderHeader(source: "viber" | "skype" | undefined, extra: Extra = {}) {
  if (source) useMessageStore.getState().setExportData({ ...viberExport(), source });
  const spies = handlers();
  renderInApp(
    <MessageHeader
      title="Alice Example (+10000000002)"
      subtitle="+10000000002"
      avatarId="viber:tel:+10000000002"
      swapped={false}
      hasMedia
      hasMoreMessages
      {...spies}
      {...extra}
    />,
  );
  await waitFor(() => document.querySelector("[data-message-header]") !== null, "the header");
  return spies;
}

const header = () => document.querySelector<HTMLElement>("[data-message-header]")!;
const icon = (name: string) => header().querySelector<HTMLElement>(`[data-viber-header-icon="${name}"]`)!;
const menuItems = () => [...document.querySelectorAll<HTMLElement>("[data-viber-header-menu] [role='menuitem']")];
const menuItem = (label: string) => menuItems().find((item) => item.textContent === label)!;

async function openInfoMenu(how: "click" | "hover" = "click") {
  if (how === "click") icon("Chat info").click();
  // React listens for mouseover to tell that the pointer came in
  else icon("Chat info").dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
  await waitFor(() => menuItems().length > 0, "the (i) menu");
}

describe("the Viber chat header's icons", () => {
  it("are Viber's five, in Viber's order, after the name", async () => {
    await renderHeader("viber");
    const icons = [...header().querySelectorAll("[data-viber-header-icon]")];
    expect(icons.map((element) => element.getAttribute("data-viber-header-icon"))).toEqual([
      "Search",
      "Add participant",
      "Voice call",
      "Video call",
      "Chat info",
    ]);
    // Each one is drawn: an outline of the same size and line as the others
    for (const element of icons) {
      const svg = element.querySelector("svg")!;
      expect(svg.getAttribute("width")).toBe("26");
      expect(svg.getAttribute("stroke-width")).toBe("1.5");
      expect(svg.getAttribute("fill")).toBe("none");
    }
    // The name comes first, and none of the default header's buttons is left beside them
    const title = header().querySelector("[data-header-title]")!;
    expect(title.compareDocumentPosition(icons[0]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(header().querySelectorAll("button[data-viber-header-icon]")).toHaveLength(5);
    expect(header().querySelector('[aria-label="Load all messages"]')).toBeNull();
    expect(header().querySelector('[aria-label="View from other person\'s perspective"]')).toBeNull();
  });

  it("search with the magnifying glass, which says whether the search is open", async () => {
    const spies = await renderHeader("viber");
    const search = header().querySelector<HTMLElement>('button[aria-label="Search messages"]')!;
    expect(search).toBe(icon("Search"));
    expect(search.getAttribute("aria-pressed")).toBe("false");
    search.click();
    expect(spies.onSearchToggle).toHaveBeenCalledTimes(1);

    unmountApp();
    await renderHeader("viber", { isSearchOpen: true });
    expect(icon("Search").getAttribute("aria-pressed")).toBe("true");
  });

  it("leave out the magnifying glass when there is nothing to search with", async () => {
    await renderHeader("viber", { onSearchToggle: undefined });
    expect(header().querySelector('[data-viber-header-icon="Search"]')).toBeNull();
    expect(header().querySelectorAll("[data-viber-header-icon]")).toHaveLength(4);
  });
});

describe("the (i) in the Viber chat header", () => {
  it("opens a menu under the mouse, with the media gallery, loading all and the role swap", async () => {
    await renderHeader("viber");
    expect(menuItems()).toHaveLength(0);
    await openInfoMenu("hover");
    expect(menuItems().map((item) => item.textContent)).toEqual([
      "Media gallery",
      "Load all messages",
      "View from other person's perspective",
    ]);
  });

  it("opens by a click as well, which is what a tap or the Enter key does", async () => {
    await renderHeader("viber");
    const info = icon("Chat info");
    expect(info.tagName).toBe("BUTTON");
    expect(info.tabIndex).toBe(0);
    expect(info.getAttribute("aria-haspopup")).toBe("menu");
    await openInfoMenu("click");
    expect(info.getAttribute("aria-expanded")).toBe("true");
  });

  it("opens the media gallery", async () => {
    const spies = await renderHeader("viber");
    await openInfoMenu();
    menuItem("Media gallery").click();
    expect(spies.onMediaGallery).toHaveBeenCalledTimes(1);
    expect(spies.onLoadAll).not.toHaveBeenCalled();
    expect(spies.onRoleSwap).not.toHaveBeenCalled();
  });

  it("loads all messages", async () => {
    const spies = await renderHeader("viber");
    await openInfoMenu();
    menuItem("Load all messages").click();
    expect(spies.onLoadAll).toHaveBeenCalledTimes(1);
  });

  it("can't start loading all messages again while they load", async () => {
    const spies = await renderHeader("viber", { isLoadingAll: true });
    await openInfoMenu();
    const item = menuItem("Load all messages");
    expect((item as HTMLButtonElement).disabled).toBe(true);
    expect(item.getAttribute("aria-busy")).toBe("true");
    item.click();
    expect(spies.onLoadAll).not.toHaveBeenCalled();
  });

  it("swaps the roles, and says so when they are swapped", async () => {
    const spies = await renderHeader("viber");
    await openInfoMenu();
    const swap = menuItem("View from other person's perspective");
    expect(swap.hasAttribute("data-checked")).toBe(false);
    expect(swap.querySelectorAll("svg")).toHaveLength(1);
    swap.click();
    expect(spies.onRoleSwap).toHaveBeenCalledTimes(1);

    unmountApp();
    await renderHeader("viber", { swapped: true });
    await openInfoMenu();
    // Its words change, and a tick joins its icon
    expect(menuItem("Switch back to your perspective").hasAttribute("data-checked")).toBe(true);
    expect(menuItem("Switch back to your perspective").querySelectorAll("svg")).toHaveLength(2);
  });

  it("offers the gallery and loading all only when the default header would", async () => {
    await renderHeader("viber", { hasMedia: false, hasMoreMessages: false });
    await openInfoMenu();
    expect(menuItems().map((item) => item.textContent)).toEqual(["View from other person's perspective"]);
  });
});

describe("Viber's add participant, voice call and video call", () => {
  it("are there to be seen and do nothing, and say so", async () => {
    const spies = await renderHeader("viber");
    const request = vi.spyOn(globalThis, "fetch");
    const before = window.location.href;
    for (const name of ["Add participant", "Voice call", "Video call"]) {
      const dummy = icon(name);
      expect(dummy.getAttribute("aria-disabled")).toBe("true");
      expect(dummy.getAttribute("aria-label")).toBe(`${name}: not available in ChatLens`);
      expect(dummy.title).toBe(`${name}: not available in ChatLens`);
      expect(dummy.getAttribute("type")).toBe("button");
      // Not a stop for the Tab key, and no menu of its own
      expect(dummy.tabIndex).toBe(-1);
      expect(dummy.hasAttribute("aria-haspopup")).toBe(false);
      dummy.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
      dummy.click();
      dummy.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    }
    for (const spy of Object.values(spies)) expect(spy).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
    expect(window.location.href).toBe(before);
    expect(menuItems()).toHaveLength(0);
    request.mockRestore();
  });
});

describe("the header in the Skype look and the default look", () => {
  for (const source of ["skype", undefined] as const) {
    it(`keeps its four buttons and has none of Viber's (${source ?? "default"})`, async () => {
      const spies = await renderHeader(source);
      expect(header().querySelector("[data-viber-header-actions]")).toBeNull();
      expect(header().querySelector("[data-viber-header-icon]")).toBeNull();
      expect(header().classList.contains("viber-header")).toBe(false);
      // The whole title, on one line, with no picture or number under it
      expect(header().textContent).toBe("Alice Example (+10000000002)");

      const buttons = [...header().querySelectorAll<HTMLButtonElement>("button")];
      // Gallery (which has no label), load all, search, role swap
      expect(buttons.map((button) => button.getAttribute("aria-label"))).toEqual([
        null,
        "Load all messages",
        "Search messages",
        "View from other person's perspective",
      ]);
      for (const button of buttons) {
        expect(button.getAttribute("data-variant")).toBe("subtle");
        expect(button.getAttribute("data-size")).toBe("lg");
        expect(button.querySelector("svg")?.getAttribute("width")).toBe("20");
        button.click();
      }
      expect(spies.onMediaGallery).toHaveBeenCalledTimes(1);
      expect(spies.onLoadAll).toHaveBeenCalledTimes(1);
      expect(spies.onSearchToggle).toHaveBeenCalledTimes(1);
      expect(spies.onRoleSwap).toHaveBeenCalledTimes(1);
    });
  }

  it("fills the search and role swap buttons while they are on, and stops a second load", async () => {
    await renderHeader("skype", { isSearchOpen: true, swapped: true, isLoadingAll: true });
    const button = (label: string) => header().querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
    expect(button("Search messages").getAttribute("data-variant")).toBe("filled");
    expect(button("Switch back to your perspective").getAttribute("data-variant")).toBe("filled");
    expect(button("Load all messages").disabled).toBe(true);
    expect(button("Load all messages").hasAttribute("data-loading")).toBe(true);
  });
});

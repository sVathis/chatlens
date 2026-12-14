import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ConversationList } from "../components/Conversation/ConversationList";
import { MessageBubble } from "../components/Message/MessageBubble";
import { getLook, skypeLook } from "../look";
import { useAvatarStore } from "../look/avatarStore";
import { formatSkypeDateTime, formatSkypeDay, formatSkypeFullTime } from "../look/skype";
import { useMessageStore } from "../store/messageStore";
import type { ProcessedMessage } from "../types/messages";
import { installLayout } from "./fixtures/layout";
import { renderApp, renderInApp, unmountApp, waitFor } from "./fixtures/renderApp";
import {
  CONVERSATION_ID,
  OTHER_ID,
  OWNER_ID,
  createSyntheticExport,
} from "./fixtures/syntheticExport";

const initialState = useMessageStore.getState();
const initialAvatars = useAvatarStore.getState();
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

let uninstallLayout: () => void;
const createObjectURL = URL.createObjectURL;
const revokeObjectURL = URL.revokeObjectURL;
let urlCount = 0;

beforeAll(() => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = false;
  uninstallLayout = installLayout();
  URL.createObjectURL = () => `blob:synthetic/${++urlCount}`;
  URL.revokeObjectURL = () => {};
});
afterAll(() => {
  uninstallLayout();
  URL.createObjectURL = createObjectURL;
  URL.revokeObjectURL = revokeObjectURL;
});
beforeEach(() => {
  useMessageStore.setState(initialState, true);
  useAvatarStore.setState({ ...initialAvatars, urls: {}, loaded: false }, true);
  window.history.replaceState(null, "", "/");
  useMessageStore.getState().setExportData(createSyntheticExport(30).chatExport);
});
afterEach(unmountApp);

// Local time, so the times below don't depend on the machine's time zone
const AT = new Date(2023, 4, 24, 12, 48).toISOString();

function message(overrides: Partial<ProcessedMessage>): ProcessedMessage {
  return {
    id: "m1",
    displayName: "Synthetic Other",
    timestamp: AT,
    content: "Synthetic text",
    type: "text",
    from: OTHER_ID,
    isOwner: false,
    originalMessageType: "RichText",
    ...overrides,
  };
}

async function renderBubble(props: Partial<ProcessedMessage>, showSender = true) {
  renderInApp(
    <div data-bubble>
      <MessageBubble message={message(props)} showSender={showSender} showTimestamp />
    </div>,
  );
  await waitFor(() => document.querySelector("[data-bubble] [data-skype-row]") !== null, "the bubble");
  return document.querySelector<HTMLElement>("[data-bubble]")!;
}

describe("the Skype look", () => {
  it("is what a Skype export gets", () => {
    expect(getLook("skype")).toBe(skypeLook);
    expect(skypeLook.ownBubble).toContain("#d4f8ff");
    expect(skypeLook.otherBubble).toContain("#f1f1f1");
  });

  it("writes times and days the way Skype does", () => {
    // Every message carries its date with its time
    expect(formatSkypeDateTime(AT)).toBe("24 May 2023, 12:48:00 PM");
    expect(formatSkypeDateTime(new Date(2023, 4, 24, 13, 12).toISOString())).toBe("24 May 2023, 1:12:00 PM");
    expect(formatSkypeDateTime("not a date")).toBe("");
    expect(formatSkypeDay(AT)).toBe("Wednesday, 24 May, 2023");
    expect(formatSkypeDay("not a date")).toBeNull();
  });

  it("puts the picture, name and time above the first of someone else's messages", async () => {
    const bubble = await renderBubble({});
    await waitFor(() => bubble.querySelector("[data-skype-bubble]") !== null, "the bubble");
    expect(bubble.querySelector("[data-skype-meta]")?.textContent).toBe("Synthetic Other, 24 May 2023, 12:48:00 PM");
    const avatar = bubble.querySelector("[data-contact-avatar]")!;
    expect(avatar.textContent).toBe("SO");
    expect(avatar.hasAttribute("data-has-picture")).toBe(false);
    expect(bubble.querySelector("[data-skype-smiley]")).not.toBeNull();
    expect(bubble.querySelector("[data-skype-bubble]")!.textContent).toBe("Synthetic text");
  });

  it("leaves the header off later messages of a run", async () => {
    const bubble = await renderBubble({}, false);
    await waitFor(() => bubble.querySelector("[data-skype-bubble]") !== null, "the bubble");
    expect(bubble.querySelector("[data-skype-meta]")).toBeNull();
    expect(bubble.querySelector("[data-contact-avatar]")).toBeNull();
  });

  it("shows only the time above the owner's messages, with no picture or smiley", async () => {
    const bubble = await renderBubble({ from: OWNER_ID, isOwner: true, displayName: "Synthetic Owner" });
    await waitFor(() => bubble.querySelector("[data-skype-bubble]") !== null, "the bubble");
    expect(bubble.querySelector("[data-skype-meta]")?.textContent).toBe("24 May 2023, 12:48:00 PM");
    expect(bubble.querySelector("[data-contact-avatar]")).toBeNull();
    expect(bubble.querySelector("[data-skype-smiley]")).toBeNull();
  });

  it("says when a message was edited", async () => {
    const first = await renderBubble({ edited: true });
    await waitFor(() => first.querySelector("[data-edited]") !== null, "the edited note");
    expect(first.querySelector("[data-skype-meta]")?.textContent).toContain("Edited");
  });

  it("shows the picture chosen for a person, here and in the conversation list", async () => {
    const bubble = await renderBubble({});
    // Choosing through the avatar's menu is covered in e2e/skypeLook.spec.ts
    const picture = new File(["synthetic"], "face.png", { type: "image/png" });
    // jsdom has no IndexedDB, so the picture is only shown, and marked as not saved
    expect(await useAvatarStore.getState().setPicture(OTHER_ID, picture)).toBe("session-only");

    await waitFor(
      () => bubble.querySelector("[data-contact-avatar][data-has-picture]") !== null,
      "the picture",
    );
    expect(bubble.querySelector("[data-contact-avatar][data-picture-unsaved]")).not.toBeNull();
    expect(useAvatarStore.getState().urls[OTHER_ID]).toMatch(/^blob:synthetic\//);

    // The chat with that person shows the same picture in the list
    unmountApp();
    renderInApp(<ConversationList searchQuery="" />);
    await waitFor(
      () =>
        document.querySelector(
          `[data-conversation-id="${CONVERSATION_ID}"] [data-contact-avatar][data-has-picture]`,
        ) !== null,
      "the picture in the list",
    );

    await useAvatarStore.getState().removePicture(OTHER_ID);
    await sleep(20);
    expect(
      document.querySelector(`[data-conversation-id="${CONVERSATION_ID}"] [data-has-picture]`),
    ).toBeNull();
  });

  it("refuses a file that isn't an image", async () => {
    const stored = await useAvatarStore
      .getState()
      .setPicture(OTHER_ID, new File(["x"], "notes.txt", { type: "text/plain" }));
    expect(stored).toBe("invalid");
    expect(useAvatarStore.getState().urls[OTHER_ID]).toBeUndefined();
  });

  it("keeps the time of every message of a run, with the full date to the second", async () => {
    const at = new Date(2023, 4, 24, 13, 14, 37).toISOString();
    const later = await renderBubble({ timestamp: at }, false);
    const time = later.querySelector("[data-skype-time]")!;
    expect(time.textContent).toBe("24 May 2023, 1:14:37 PM");
    expect(time.getAttribute("datetime")).toBe(at);
    const full = later.querySelector("[data-skype-full-time]")!.getAttribute("title")!;
    expect(full).toMatch(/24 May 2023/);
    expect(full).toMatch(/1:14:37/);
    unmountApp();

    // The first of a run has its time in the header, and the full date too
    const first = await renderBubble({ timestamp: at });
    expect(first.querySelector("[data-skype-time]")).toBeNull();
    expect(first.querySelector("[data-skype-meta]")!.getAttribute("title")).toMatch(/1:14:37/);
    expect(first.querySelector("[data-skype-full-time]")!.getAttribute("title")).toMatch(/1:14:37/);
  });

  it("with the roles swapped, shows the sender's own picture under the name shown", async () => {
    // Swapped, the owner's messages appear on the other side, under the user's name
    renderInApp(
      <div data-bubble>
        <MessageBubble
          message={message({ from: OWNER_ID, isOwner: false, displayName: "Synthetic Owner" })}
          showSender
          showTimestamp
          isRoleSwapped
          userDisplayName="Shown Name"
        />
      </div>,
    );
    await waitFor(() => document.querySelector("[data-skype-row]") !== null, "the bubble");
    expect(document.querySelector("[data-skype-meta]")!.textContent).toBe("Shown Name, 24 May 2023, 12:48:00 PM");
    expect(document.querySelector("[data-contact-avatar]")!.textContent).toBe("SN");

    // A picture is kept by sender ID, so it follows the person whichever side they are on
    await useAvatarStore
      .getState()
      .setPicture(OWNER_ID, new File(["synthetic"], "owner.png", { type: "image/png" }));
    await waitFor(
      () => document.querySelector("[data-contact-avatar][data-has-picture]") !== null,
      "the owner's picture",
    );
  });

  it("writes the day across the conversation, as Skype does", async () => {
    renderApp();
    await waitFor(() => document.querySelector("[data-date-row]") !== null, "a date row");
    for (const row of document.querySelectorAll("[data-date-row]")) {
      expect(row.textContent).toMatch(/^[A-Z][a-z]+day, \d{1,2} [A-Z][a-z]+, \d{4}$/);
    }
  });

  // Calls, system messages and notices have no bubble: their date and time are under them
  it.each(["call", "system", "notice"] as const)(
    "shows the date and time of a %s, to the second, whether or not it ends a run",
    async (type) => {
      for (const showTimestamp of [true, false]) {
        renderInApp(
          <div data-bubble>
            <MessageBubble
              message={message({ type, content: "Synthetic event", originalMessageType: "Event" })}
              showSender
              showTimestamp={showTimestamp}
            />
          </div>,
        );
        await waitFor(() => document.querySelector("[data-bubble] [data-event-time]") !== null, "the time");
        const times = document.querySelectorAll<HTMLElement>("[data-bubble] time");
        // Once, not beside the default look's own time
        expect(times).toHaveLength(1);
        expect(times[0].textContent).toBe("24 May 2023, 12:48:00 PM");
        expect(times[0].getAttribute("datetime")).toBe(AT);
        expect(times[0].title).toBe(formatSkypeFullTime(AT));
        expect(times[0].title).toMatch(/12:48:00/);
        expect(document.querySelector("[data-bubble] sup")).toBeNull();
        unmountApp();
      }
    },
  );
});

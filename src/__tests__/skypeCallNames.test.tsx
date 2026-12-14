import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { MessageBubble } from "../components/Message/MessageBubble";
import { processForDisplay } from "../sources";
import { skypeSource } from "../sources/skype";
import { conversationNames, getMessagePreview, processMessages } from "../sources/skype/messageProcessor";
import type { Message } from "../sources/skype/types";
import { useMessageStore } from "../store/messageStore";
import { sanitizeMessageHtml } from "../utils/sanitizeHtml";
import { installLayout } from "./fixtures/layout";
import { renderInApp, unmountApp, waitFor } from "./fixtures/renderApp";
import { CONVERSATION_ID, OTHER_ID, OWNER_ID, createSyntheticExport } from "./fixtures/syntheticExport";

const initialState = useMessageStore.getState();
let uninstallLayout: () => void;
beforeAll(() => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = false;
  uninstallLayout = installLayout();
});
afterAll(() => uninstallLayout());
beforeEach(() => {
  useMessageStore.setState(initialState, true);
  useMessageStore.getState().setExportData(createSyntheticExport(30).chatExport);
});
afterEach(unmountApp);

const at = (minute: number) => new Date(2023, 4, 24, 12, minute).toISOString();
const text = (id: string, from: string, name: string | null, minute: number): Message => ({
  id,
  displayName: name,
  originalarrivaltime: at(minute),
  messagetype: "RichText",
  version: 1,
  content: "Synthetic text",
  conversationid: CONVERSATION_ID,
  from,
});
/** A call as Skype records it: its own list of participants, each with a name. */
const call = (id: string, minute: number, parts: [identity: string, name: string][]): Message => ({
  id,
  displayName: null,
  originalarrivaltime: at(minute),
  messagetype: "Event/Call",
  version: 1,
  content:
    `<partlist type="ended" alt="">` +
    parts.map(([identity, name]) => `<part identity="${identity}"><name>${name}</name><duration>868</duration></part>`).join("") +
    `</partlist>`,
  conversationid: CONVERSATION_ID,
  from: OWNER_ID,
});

// The other person's messages carry one name; the call record has another for them
const CALL = call("c1", 10, [
  [OTHER_ID, "Profile Name Of Other"],
  [OWNER_ID, "Synthetic Owner"],
]);
const MESSAGES = [CALL, text("m2", OWNER_ID, "Synthetic Owner", 5), text("m1", OTHER_ID, "Shown Other", 0)];
const callContent = (messages: Message[], swapped = false) =>
  processMessages(messages, OWNER_ID, swapped).find((m) => m.type === "call")!.content;

describe("the names a conversation's people go by", () => {
  it("are the names on their messages, by ID whatever its prefix or case", () => {
    const names = conversationNames(MESSAGES);
    expect(names.get(OTHER_ID.replace(/^\d+:/, "").toLowerCase())).toBe("Shown Other");
    expect(names.get(OWNER_ID.replace(/^\d+:/, "").toLowerCase())).toBe("Synthetic Owner");
    // Worked out once per conversation
    expect(conversationNames(MESSAGES)).toBe(names);
  });
});

describe("a call line", () => {
  it("names a person as the conversation does, with the call record's name in a tooltip", () => {
    const content = callContent(MESSAGES);
    expect(content).toBe(
      'Call ended • 14m 28s • <abbr title="Name in the call record: Profile Name Of Other">Shown Other</abbr>, You',
    );
    // The tooltip survives the viewer's sanitizer, as text
    expect(sanitizeMessageHtml(content)).toBe(content);
  });

  it("leaves a name alone when the conversation and the call record agree, or nothing else is known", () => {
    const agreeing = [call("c1", 10, [[OTHER_ID, "Shown Other"]]), text("m1", OTHER_ID, "Shown Other", 0)];
    expect(callContent(agreeing)).toBe("Call ended • 14m 28s • Shown Other");
    // Someone with no messages in the conversation keeps the call record's name
    const stranger = [call("c1", 10, [["8:live:.cid.synthetic-stranger", "Stranger Name"]])];
    expect(callContent(stranger)).toBe("Call ended • 14m 28s • Stranger Name");
  });

  it("matches the person by ID even when the call record writes it without its prefix", () => {
    const bare = OTHER_ID.replace(/^\d+:/, "");
    const messages = [call("c1", 10, [[bare, "Profile Name Of Other"]]), text("m1", OTHER_ID, "Shown Other", 0)];
    expect(callContent(messages)).toContain(">Shown Other</abbr>");
  });

  it("with the roles swapped, names the owner as the conversation does too", () => {
    const messages = [
      call("c1", 10, [
        [OTHER_ID, "Profile Name Of Other"],
        [OWNER_ID, "Profile Name Of Owner"],
      ]),
      text("m2", OWNER_ID, "Shown Owner", 5),
      text("m1", OTHER_ID, "Shown Other", 0),
    ];
    expect(callContent(messages, true)).toBe(
      'Call ended • 14m 28s • You, <abbr title="Name in the call record: Profile Name Of Owner">Shown Owner</abbr>',
    );
  });

  it("can't smuggle markup in through either name", () => {
    const messages = [
      call("c1", 10, [[OTHER_ID, 'Evil" onmouseover="alert(1)']]),
      text("m1", OTHER_ID, "<img src=x onerror=alert(1)>", 0),
    ];
    const [shown] = processForDisplay(skypeSource, messages, { ownerId: OWNER_ID, swapped: false });
    const holder = document.createElement("div");
    holder.innerHTML = shown.content;
    expect(holder.querySelector("img")).toBeNull();
    const abbr = holder.querySelector("abbr")!;
    expect(abbr.getAttributeNames()).toEqual(["title"]);
    expect(abbr.getAttribute("title")).toBe('Name in the call record: Evil" onmouseover="alert(1)');
  });

  it("is previewed in the conversation list as text, with the conversation's name", () => {
    expect(getMessagePreview(CALL, OWNER_ID, MESSAGES[1], conversationNames(MESSAGES))).toBe(
      "Call ended • 14m 28s • Shown Other, You",
    );
    expect(skypeSource.preview(MESSAGES, OWNER_ID)).toBe("Call ended • 14m 28s • Shown Other, You");
  });

  it("shows the tooltip on screen", async () => {
    const [shown] = processForDisplay(skypeSource, MESSAGES, { ownerId: OWNER_ID, swapped: false });
    renderInApp(<MessageBubble message={shown} showSender showTimestamp />);
    await waitFor(() => document.querySelector("abbr") !== null, "the call line");
    const abbr = document.querySelector("abbr")!;
    expect(abbr.textContent).toBe("Shown Other");
    expect(abbr.getAttribute("title")).toBe("Name in the call record: Profile Name Of Other");
  });
});

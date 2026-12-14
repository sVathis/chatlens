import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { MessageBubble } from "../components/Message/MessageBubble";
import { processForDisplay } from "../sources";
import { viberSource } from "../sources/viber";
import type { ViberExport } from "../sources/viber/types";
import type { ChatExport } from "../model/chat";
import { viberLook } from "../look";
import { useAvatarStore } from "../look/avatarStore";
import { formatViberTime } from "../look/viber";
import { useMessageStore } from "../store/messageStore";
import { installLayout } from "./fixtures/layout";
import { renderApp, renderInApp, unmountApp, waitFor } from "./fixtures/renderApp";
import sample from "./fixtures/viberSample.json";

const initialState = useMessageStore.getState();
const initialAvatars = useAvatarStore.getState();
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
  useAvatarStore.setState({ ...initialAvatars, urls: {}, unsaved: {}, loaded: false }, true);
  window.history.replaceState(null, "", "/");
});
afterEach(unmountApp);

const DIRECT = "viber:10";
const GROUP = "viber:20";
const COMMUNITY = "viber:30";

function loadExport(change?: (data: ViberExport) => void): ChatExport {
  const data = structuredClone(sample) as unknown as ViberExport;
  change?.(data);
  const chat = viberSource.fromJson(data);
  // The sticker's image, so it shows as a sticker
  chat.mediaFiles = new Map([["media/stickers/00040103.png", new File(["x"], "00040103.png")]]);
  return chat;
}

/** A chat's messages as bubbles, without the virtualised list. */
async function renderBubbles(conversationId: string, change?: (data: ViberExport) => void) {
  const chat = loadExport(change);
  useMessageStore.getState().setExportData(chat);
  const conversation = chat.conversations.find((c) => c.id === conversationId)!;
  const messages = processForDisplay(
    viberSource,
    conversation.messages,
    { ownerId: chat.ownerId, swapped: false, mediaFiles: chat.mediaFiles },
    conversation.reactions,
  );
  const isGroup = conversation.kind === "group" || conversation.kind === "community";
  renderInApp(
    <div>
      {messages.map((message) => (
        <div key={message.id} data-bubble-for={message.id}>
          <MessageBubble message={message} showSender showTimestamp isGroup={isGroup} />
        </div>
      ))}
    </div>,
  );
  await waitFor(() => document.querySelector("[data-bubble-for]") !== null, "the bubbles");
}
const bubble = (id: string) => document.querySelector<HTMLElement>(`[data-bubble-for="${id}"]`)!;

describe("the Viber look's colours", () => {
  it("are Viber for desktop's: off-white page, white and light blue bubbles", () => {
    expect(viberLook.chatBackground).toContain("#faf8f9");
    expect(viberLook.otherBubble).toContain("#ffffff");
    expect(viberLook.ownBubble).toContain("#e0eefc");
    // Text on the owner's media is dark now that their bubble is light
    expect(viberLook.mediaOwnText).not.toBe("white");
    expect(viberLook.accent).toBe("#7360f2");
  });
});

describe("a direct Viber chat in the shared model", () => {
  it("knows the other person and their number, and a group or community doesn't", () => {
    const chat = loadExport();
    const byId = (id: string) => chat.conversations.find((c) => c.id === id)!;
    expect(byId(DIRECT).contactId).toBe("viber:2");
    expect(byId(DIRECT).subtitle).toBe("+10000000002");
    expect(byId(GROUP).contactId).toBeUndefined();
    expect(byId(GROUP).subtitle).toBeUndefined();
    expect(byId(COMMUNITY).contactId).toBeUndefined();
  });

  it("names the owner as the author of a quote of their own message", () => {
    const chat = loadExport((data) => {
      const direct = data.chats.find((c) => c.id === 10)!;
      const own = direct.messages.find((m) => m.outgoing)!;
      direct.messages.push({
        id: 199,
        timestamp: own.timestamp + 1000,
        authorId: 2,
        outgoing: false,
        kind: "text",
        text: "Replying",
        replyTo: { text: "Quoted", messageId: own.id },
      });
    });
    const message = chat.conversations
      .find((c) => c.id === DIRECT)!
      .messages.find((m) => m.id === "199") as unknown as { replyTo: { author?: string } };
    expect(message.replyTo.author).toBe("Me Synthetic");
  });

  it("has no author for a quote of a message that isn't in the export", () => {
    const chat = loadExport();
    const quoting = chat.conversations
      .find((c) => c.id === GROUP)!
      .messages.find(
        (m) => (m as unknown as { replyTo?: { text?: string } }).replyTo?.text === "Earlier message not exported",
      ) as unknown as { replyTo: { author?: string; messageId?: string } };
    expect(quoting.replyTo.messageId).toBeUndefined();
    expect(quoting.replyTo.author).toBeUndefined();
  });
});

describe("Viber messages on screen", () => {
  it("have the time inside the bubble and Viber's heart beside it, on either side", async () => {
    await renderBubbles(DIRECT);
    const received = bubble("101");
    expect(received.querySelector("[data-viber-bubble] [data-bubble-time]")?.textContent).toBe(
      formatViberTime(new Date(1700000000000).toISOString()),
    );
    expect(received.querySelector("[data-viber-heart]")?.getAttribute("aria-hidden")).toBe("true");

    // The owner's message (102) has its heart too, at the left of the bubble
    expect(bubble("102").querySelector("[data-viber-heart]")).not.toBeNull();
  });

  it("mark a reply with Viber's reply arrow, and quote with the author's name", async () => {
    await renderBubbles(DIRECT);
    // 102 replies to Alice's 101
    const reply = bubble("102");
    expect(reply.querySelector("[data-reply-mark]")).not.toBeNull();
    expect(reply.querySelector("[data-quote-author]")?.textContent).toBe("Alice Example");
    // A message that doesn't reply to anything has no arrow
    expect(bubble("101").querySelector("[data-reply-mark]")).toBeNull();
  });

  it("show a sticker with no heart, as it has no bubble", async () => {
    await renderBubbles(DIRECT);
    await waitFor(() => bubble("108").querySelector("img") !== null, "the sticker");
    expect(bubble("108").querySelector("[data-viber-bubble]")).toBeNull();
    expect(bubble("108").querySelector("[data-viber-heart]")).toBeNull();
  });

  it("show a call as Viber's grey pill, with its time and a phone icon", async () => {
    await renderBubbles(DIRECT);
    const call = document.querySelector<HTMLElement>("[data-viber-call]")!;
    expect(call.textContent).toContain("Call");
    expect(call.querySelector("[data-call-time]")?.textContent).toMatch(/^\d{1,2}:\d\d [AP]M$/);
    expect(call.querySelector("svg")).not.toBeNull();
  });

  it("show the picture chosen for someone in a group beside their messages", async () => {
    await renderBubbles(GROUP);
    await useAvatarStore
      .getState()
      .setPicture("viber:3", new File(["synthetic"], "bob.png", { type: "image/png" }));
    await waitFor(
      () => document.querySelector("[data-contact-avatar][data-has-picture]") !== null,
      "Bob's picture",
    );
    // Bob's picture, and only Bob's: Alice keeps her initials
    expect(document.querySelector('[aria-label="Picture of Bob Example"] [data-has-picture]')).not.toBeNull();
    const alice = document.querySelector('[aria-label="Picture of Alice Example"] [data-contact-avatar]')!;
    expect(alice.hasAttribute("data-has-picture")).toBe(false);
    expect(alice.textContent).toBe("AE");
  });
});

describe("the Viber chat header and list", () => {
  it("show the person's picture, their name and, under it, their number", async () => {
    useMessageStore.getState().setExportData(loadExport());
    renderApp();
    await waitFor(() => useMessageStore.getState().selectedConversationId !== null, "a selection");
    useMessageStore.getState().selectConversation(DIRECT);
    await waitFor(
      () => document.querySelector("[data-header-subtitle]") !== null,
      "the header's number",
    );
    const header = document.querySelector<HTMLElement>("[data-message-header]")!;
    // The number isn't repeated after the name
    expect(header.querySelector("[data-header-title]")?.textContent).toBe("Alice Example");
    expect(header.querySelector("[data-header-subtitle]")?.textContent).toBe("+10000000002");
    expect(header.querySelector("[data-contact-avatar]")?.textContent).toBe("AE");

    // A picture chosen for Alice shows in the header and on her chat in the list
    await useAvatarStore
      .getState()
      .setPicture("viber:2", new File(["synthetic"], "alice.png", { type: "image/png" }));
    await waitFor(
      () => header.querySelector("[data-contact-avatar][data-has-picture]") !== null,
      "the header picture",
    );
  });

  it("shows the list's pictures by contact, so a direct chat shows the person's", async () => {
    useMessageStore.getState().setExportData(loadExport());
    await useAvatarStore
      .getState()
      .setPicture("viber:2", new File(["synthetic"], "alice.png", { type: "image/png" }));
    const { ConversationList } = await import("../components/Conversation/ConversationList");
    renderInApp(<ConversationList searchQuery="" />);
    await waitFor(
      () => document.querySelector(`[data-conversation-id="${DIRECT}"] [data-contact-avatar]`) !== null,
      "the list",
    );
    expect(
      document.querySelector(`[data-conversation-id="${DIRECT}"] [data-contact-avatar][data-has-picture]`),
    ).not.toBeNull();
    // The group has no single person, so it keeps its initials
    expect(
      document.querySelector(`[data-conversation-id="${GROUP}"] [data-contact-avatar][data-has-picture]`),
    ).toBeNull();
  });
});

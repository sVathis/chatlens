import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { MessageBubble } from "../components/Message/MessageBubble";
import { processForDisplay } from "../sources";
import { viberSource } from "../sources/viber";
import type { ViberExport } from "../sources/viber/types";
import { SESSION_AVATAR_PREFIX, type ChatExport } from "../model/chat";
import { viberLook } from "../look";
import { useAvatarStore } from "../look/avatarStore";
import { formatViberDateTime } from "../look/viber";
import { useMessageStore } from "../store/messageStore";
import { filterMessages } from "../utils/messageSearch";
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
// Where the sample's people's pictures are kept: by phone number
const ALICE = "viber:tel:+10000000002";
const BOB = "viber:tel:+10000000003";
const ME = "viber:tel:+10000000001";

function loadExport(change?: (data: ViberExport) => void): ChatExport {
  const data = structuredClone(sample) as unknown as ViberExport;
  change?.(data);
  const chat = viberSource.fromJson(data);
  // The sticker's image, so it shows as a sticker
  chat.mediaFiles = new Map([["media/stickers/00040103.png", new File(["x"], "00040103.png")]]);
  return chat;
}

/** A chat's messages as bubbles, without the virtualised list. */
async function renderBubbles(
  conversationId: string,
  change?: (data: ViberExport) => void,
  adjust?: (messages: ReturnType<typeof processForDisplay>) => void,
) {
  const chat = loadExport(change);
  useMessageStore.getState().setExportData(chat);
  const conversation = chat.conversations.find((c) => c.id === conversationId)!;
  const messages = processForDisplay(
    viberSource,
    conversation.messages,
    { ownerId: chat.ownerId, swapped: false, mediaFiles: chat.mediaFiles },
    conversation.reactions,
  );
  adjust?.(messages);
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
  it("knows the other person of a direct chat, and a group or community has none", () => {
    const chat = loadExport();
    const byId = (id: string) => chat.conversations.find((c) => c.id === id)!;
    expect(byId(DIRECT).contactId).toBe("viber:2");
    expect(chat.people?.["viber:2"]).toEqual({
      name: "Alice Example",
      number: "+10000000002",
      avatarKey: ALICE,
    });
    expect(chat.people?.["viber:self"]).toMatchObject({ name: "Me Synthetic", number: "+10000000001" });
    expect(byId(GROUP).contactId).toBeUndefined();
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
      formatViberDateTime(new Date(1700000000000).toISOString()),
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

  it("show a photo with a caption in one bubble, the time on the photo and no file name", async () => {
    await renderBubbles(DIRECT, (data) => {
      // The photo's file, so it shows as a photo (in the sample it isn't in the export)
      data.chats.find((c) => c.id === 10)!.messages.find((m) => m.id === 104)!.media!.path =
        "media/stickers/00040103.png";
    });
    await waitFor(() => bubble("104").querySelector("img") !== null, "the photo");
    const photo = bubble("104").querySelector<HTMLElement>("[data-viber-media-bubble]")!;
    expect(photo.querySelector("img")).not.toBeNull();
    expect(photo.querySelector("[data-viber-caption]")?.textContent).toBe("Look at this");
    // The time is drawn on the photo, before the caption
    const time = photo.querySelector("[data-bubble-time]")!;
    expect(time.hasAttribute("data-on-photo")).toBe(true);
    expect(time.compareDocumentPosition(photo.querySelector("[data-viber-caption]")!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(photo.textContent).not.toContain(".png");
  });

  it("open the list of edits on a photo with a caption without opening the photo", async () => {
    await renderBubbles(
      DIRECT,
      (data) => {
        data.chats.find((c) => c.id === 10)!.messages.find((m) => m.id === 104)!.media!.path =
          "media/stickers/00040103.png";
      },
      (messages) => {
        const photo = messages.find((m) => m.id === "104")!;
        photo.edited = true;
        photo.edits = [
          { timestamp: photo.timestamp, text: "Look at tihs" },
          { timestamp: photo.timestamp, text: "Look at this" },
        ];
      },
    );
    await waitFor(() => bubble("104").querySelector("img") !== null, "the photo");
    // The viewer is a dialog; so is the list of edits, which isn't it
    const viewer = () => document.querySelector('[role="dialog"]:not([data-edit-history])');
    const settle = () => new Promise((resolve) => setTimeout(resolve, 100));

    const edited = bubble("104").querySelector<HTMLElement>("[data-on-photo] [data-edited]")!;
    expect(edited.tagName).toBe("BUTTON");
    edited.click();
    await waitFor(() => document.querySelector("[data-edit-history]") !== null, "the list of edits");
    await settle();
    expect(viewer()).toBeNull();
    // A click in the list, which is in a portal, doesn't reach the photo either
    document.querySelector<HTMLElement>("[data-edit-history] [data-edit-version]")!.click();
    await settle();
    expect(viewer()).toBeNull();

    // The photo itself still opens
    bubble("104").querySelector<HTMLElement>("[data-viber-media-bubble] img")!.click();
    await waitFor(() => viewer() !== null, "the viewer");
  });

  it("show a sticker with no heart, as it has no bubble", async () => {
    await renderBubbles(DIRECT);
    await waitFor(() => bubble("108").querySelector("img") !== null, "the sticker");
    expect(bubble("108").querySelector("[data-viber-bubble]")).toBeNull();
    expect(bubble("108").querySelector("[data-viber-heart]")).toBeNull();
  });

  it("show a call as Viber's grey bubble, with the time alone as Viber writes it and a phone icon", async () => {
    await renderBubbles(DIRECT);
    const call = document.querySelector<HTMLElement>("[data-viber-call]")!;
    expect(call.textContent).toContain("Call");
    expect(call.querySelector("[data-call-time]")?.textContent).toMatch(/^\d{1,2}:\d\d [AP]M$/);
    // The date and the seconds are still there, on hover
    expect(call.getAttribute("title")).toMatch(/day, .*\d{4}.*:\d\d:\d\d/);
    expect(call.querySelector("svg")).not.toBeNull();
    expect(call.hasAttribute("data-call-missed")).toBe(false);
  });

  it("show a call's date when its time is clicked or tapped, for there is no hover on a phone", async () => {
    await renderBubbles(DIRECT);
    const time = document.querySelector<HTMLButtonElement>("[data-viber-call] [data-call-time]")!;
    const clock = time.textContent;
    time.click();
    await waitFor(() => time.getAttribute("aria-pressed") === "true", "the date shown");
    expect(time.textContent).toMatch(/^\d{1,2} [A-Z][a-z]+ \d{4}, \d{1,2}:\d\d:\d\d [AP]M$/);
    time.click();
    await waitFor(() => time.getAttribute("aria-pressed") === "false", "the time alone again");
    expect(time.textContent).toBe(clock);
  });

  it("mark a missed call, which Viber shows in red, and no other call", async () => {
    await renderBubbles(DIRECT, (data) => {
      Object.assign(data.chats.find((c) => c.id === 10)!.messages.find((m) => m.id === 113)!, {
        call: { missed: true, incoming: true, video: true },
      });
    });
    const missed = bubble("113").querySelector<HTMLElement>("[data-viber-call]")!;
    expect(missed.textContent).toContain("Missed video call");
    // The colours themselves are checked in a browser (e2e/viberLook.spec.ts)
    expect(missed.hasAttribute("data-call-missed")).toBe(true);
  });

  it("show how long a call lasted in brackets after it, as Viber does", async () => {
    await renderBubbles(DIRECT, (data) => {
      Object.assign(data.chats.find((c) => c.id === 10)!.messages.find((m) => m.id === 113)!, {
        call: { incoming: true, video: true, durationMs: 29000 },
      });
    });
    const call = bubble("113").querySelector<HTMLElement>("[data-viber-call]")!;
    expect(call.textContent!.replace(/\s+/g, " ")).toContain("Incoming video call (0:29)");
    expect(call.hasAttribute("data-call-missed")).toBe(false);
  });

  it("show a call the export says nothing about in the middle, with a phone and no arrow", async () => {
    await renderBubbles(DIRECT);
    const call = bubble("113").querySelector<HTMLElement>("[data-viber-call]")!;
    expect(call.hasAttribute("data-center-pill")).toBe(true);
    expect(call.hasAttribute("data-call-side")).toBe(false);
    expect(call.querySelector("[data-call-direction]")).toBeNull();
    expect(call.querySelector("[data-call-icon]")?.getAttribute("data-call-icon")).toBe("phone");
  });

  it("show a call answered on another device as Viber does: on my side, with an incoming arrow and a camera", async () => {
    await renderBubbles(DIRECT, (data) => {
      Object.assign(data.chats.find((c) => c.id === 10)!.messages.find((m) => m.id === 113)!, {
        outgoing: true,
        call: { answeredElsewhere: true, incoming: true, video: true },
        reactions: { others: { "2": 1 } },
      });
    });
    const row = bubble("113");
    const call = row.querySelector<HTMLElement>("[data-viber-call]")!;
    expect(call.getAttribute("data-call-side")).toBe("end");
    expect(call.hasAttribute("data-center-pill")).toBe(false);
    expect((call.parentElement as HTMLElement).style.textAlign).toBe("right");
    expect(call.textContent).toContain("Answered on another device");
    const arrow = call.querySelector("[data-call-direction]")!;
    expect(arrow.getAttribute("data-call-direction")).toBe("incoming");
    expect(arrow.getAttribute("aria-label")).toBe("Incoming");
    // The arrow is before the time, on the line under the text
    const time = call.querySelector("[data-call-time]")!;
    expect(arrow.compareDocumentPosition(time) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(time.textContent).toMatch(/^\d{1,2}:\d\d [AP]M$/);
    expect(call.querySelector("[data-call-icon]")?.getAttribute("data-call-icon")).toBe("video");
    // A call entry, not a message: no bubble of text and no heart
    expect(row.querySelector("[data-viber-heart]")).toBeNull();
    expect(row.querySelector("[data-viber-bubble]")).toBeNull();
    // Its reactions are on its side too
    expect(row.querySelector<HTMLElement>("[data-reactions]")?.style.getPropertyValue("--group-justify")).toBe(
      "flex-end",
    );
  });

  it("show an outgoing call from the other person's side when the export puts it there", async () => {
    await renderBubbles(DIRECT, (data) => {
      Object.assign(data.chats.find((c) => c.id === 10)!.messages.find((m) => m.id === 113)!, {
        outgoing: false,
        call: { incoming: false },
      });
    });
    const call = bubble("113").querySelector<HTMLElement>("[data-viber-call]")!;
    expect(call.getAttribute("data-call-side")).toBe("start");
    expect(call.textContent).toContain("Outgoing call");
    expect(call.querySelector("[data-call-direction]")?.getAttribute("aria-label")).toBe("Outgoing");
    expect(call.querySelector("[data-call-icon]")?.getAttribute("data-call-icon")).toBe("phone");
    // Who it was with is a tooltip on Viber's words, which don't name them
    expect(call.querySelector("abbr")?.getAttribute("title")).toBe("Call with: Alice Example");
    expect(call.textContent).not.toContain("Alice Example");
  });

  it("show a call on its side with no arrow when the export doesn't say who rang", async () => {
    await renderBubbles(DIRECT, (data) => {
      Object.assign(data.chats.find((c) => c.id === 10)!.messages.find((m) => m.id === 113)!, { outgoing: true });
    });
    const call = bubble("113").querySelector<HTMLElement>("[data-viber-call]")!;
    expect(call.getAttribute("data-call-side")).toBe("end");
    expect(call.querySelector("[data-call-direction]")).toBeNull();
    expect(call.textContent).toContain("Call with Alice Example");
  });

  it("show when a system message happened, to the second, under its text", async () => {
    await renderBubbles(DIRECT);
    const pill = bubble("115").querySelector<HTMLElement>("[data-center-pill]")!;
    expect(pill.querySelector("[data-pill-text]")?.textContent).toBe("Call or notice — details not in this export");
    const time = pill.querySelector("[data-pill-time]")!;
    expect(time.textContent).toMatch(/^\d{1,2} [A-Z][a-z]+ \d{4}, \d{1,2}:\d\d:\d\d [AP]M$/);
    expect(new Date(time.textContent!.replace(",", "")).getTime()).toBe(1700000840000);
    // The weekday too, on hover
    expect(pill.getAttribute("title")).toMatch(/day, .*\d{4}/);
  });

  it("find a call by what it says, and a message the exporter could not read by its note", () => {
    const chat = loadExport((data) => {
      Object.assign(data.chats.find((c) => c.id === 10)!.messages.find((m) => m.id === 113)!, {
        outgoing: true,
        call: { answeredElsewhere: true },
      });
    });
    const conversation = chat.conversations.find((c) => c.id === DIRECT)!;
    const messages = processForDisplay(viberSource, conversation.messages, {
      ownerId: chat.ownerId,
      swapped: false,
      mediaFiles: chat.mediaFiles,
    });
    const found = (query: string) => filterMessages(messages, query).map((m) => m.id);
    expect(found("another device")).toEqual(["113"]);
    expect(found("not in this export")).toContain("115");
    expect(found("[system message]")).toEqual([]);
  });

  it("show the picture chosen for someone in a group beside their messages", async () => {
    await renderBubbles(GROUP);
    await useAvatarStore
      .getState()
      .setPicture(BOB, new File(["synthetic"], "bob.png", { type: "image/png" }));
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
      .setPicture(ALICE, new File(["synthetic"], "alice.png", { type: "image/png" }));
    await waitFor(
      () => header.querySelector("[data-contact-avatar][data-has-picture]") !== null,
      "the header picture",
    );
  });

  it("shows the list's pictures by contact, so a direct chat shows the person's", async () => {
    useMessageStore.getState().setExportData(loadExport());
    await useAvatarStore
      .getState()
      .setPicture(ALICE, new File(["synthetic"], "alice.png", { type: "image/png" }));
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

describe("whose picture is whose", () => {
  // A chat and a contact with the same number in Viber's database, which are unrelated
  const colliding = (data: ViberExport) => {
    data.contacts!["20"] = { name: "Carol Example" };
    data.chats.push(
      { id: 40, title: "Carol Example", type: "direct", memberIds: [20], messages: [
        { id: 401, timestamp: 1700002000000, authorId: 20, outgoing: false, kind: "text", text: "Hi" },
      ] },
    );
  };

  it("keeps a contact's picture and a chat's apart, even when their IDs are the same number", async () => {
    const chat = loadExport(colliding);
    // Group chat 20 and contact 20 (Carol, who has no number)
    const group = chat.conversations.find((c) => c.id === GROUP)!;
    const carolKey = chat.people!["viber:20"].avatarKey!;
    expect(group.avatarKey).toBeDefined();
    expect(group.avatarKey).not.toBe(carolKey);

    useMessageStore.getState().setExportData(chat);
    const { ConversationList } = await import("../components/Conversation/ConversationList");
    renderInApp(<ConversationList searchQuery="" />);
    const avatar = (id: string) =>
      document.querySelector(`[data-conversation-id="${id}"] [data-contact-avatar]`);
    await waitFor(() => avatar("viber:40") !== null, "the list");

    await useAvatarStore.getState().setPicture(carolKey, new File(["c"], "carol.png", { type: "image/png" }));
    await waitFor(() => avatar("viber:40")!.hasAttribute("data-has-picture"), "Carol's picture");
    // The group with the same number doesn't show Carol's picture
    expect(avatar(GROUP)!.hasAttribute("data-has-picture")).toBe(false);

    // And removing the group's picture leaves Carol's
    await useAvatarStore.getState().setPicture(group.avatarKey!, new File(["g"], "group.png", { type: "image/png" }));
    await waitFor(() => avatar(GROUP)!.hasAttribute("data-has-picture"), "the group's picture");
    await useAvatarStore.getState().removePicture(group.avatarKey!);
    await waitFor(() => !avatar(GROUP)!.hasAttribute("data-has-picture"), "the group's picture gone");
    expect(avatar("viber:40")!.hasAttribute("data-has-picture")).toBe(true);
  });

  it("keeps pictures by phone number, the same in any account's export", () => {
    const mine = loadExport();
    // Someone else's export, where contact 2 is Bob and Alice is contact 7
    const theirs = loadExport((data) => {
      data.self = { contactIds: [1], name: "Other Owner", number: "+19999999999" };
      data.contacts = {
        "1": { name: "Other Owner", number: "+19999999999" },
        "2": { name: "Bob Example", number: "+10000000003" },
        "7": { name: "Alice Example", number: "+1 000-000-0002" },
      };
    });
    // Contact 2 is a different person in each, so a different picture
    expect(theirs.people!["viber:2"].avatarKey).not.toBe(mine.people!["viber:2"].avatarKey);
    expect(theirs.people!["viber:2"].avatarKey).toBe(BOB);
    // Alice is the same person under another ID, and another way of writing her number
    expect(theirs.people!["viber:7"].avatarKey).toBe(ALICE);
  });

  it("keeps a person with no number by account, the same across exports of one account", () => {
    const noNumber = (owner: string) => (data: ViberExport) => {
      data.self = { contactIds: [1], name: "Owner", number: owner };
      data.contacts!["2"] = { name: "Alice Example" };
    };
    const first = loadExport(noNumber("+10000000001")).people!["viber:2"].avatarKey;
    const again = loadExport(noNumber("+10000000001")).people!["viber:2"].avatarKey;
    const otherAccount = loadExport(noNumber("+19999999999")).people!["viber:2"].avatarKey;
    expect(first).toBe(again);
    expect(first).not.toBe(otherAccount);
    expect(first).not.toMatch(/^viber:\d+$/);
    // Chats too
    const chatKey = (owner: string) =>
      loadExport(noNumber(owner)).conversations.find((c) => c.id === GROUP)!.avatarKey;
    expect(chatKey("+10000000001")).toBe(chatKey("+10000000001"));
    expect(chatKey("+10000000001")).not.toBe(chatKey("+19999999999"));
  });

  it("without the owner's number, keeps nothing by account: two owners can share a name", () => {
    // Two different accounts, both owned by an "Alex" with no number, or with no owner at all
    const alex = (data: ViberExport) => {
      data.self = { contactIds: [1], name: "Alex" };
      data.contacts!["2"] = { name: "Someone" };
    };
    const noOwner = (data: ViberExport) => {
      delete data.self;
      data.contacts!["2"] = { name: "Someone" };
    };
    for (const change of [alex, noOwner]) {
      const first = loadExport(change);
      const second = loadExport(change);
      const keys = (chat: ChatExport) => [
        chat.people!["viber:2"].avatarKey!,
        chat.people!["viber:self"].avatarKey!,
        chat.people!["viber:unknown"].avatarKey!,
        chat.conversations.find((c) => c.id === GROUP)!.avatarKey!,
      ];
      for (const [a, b] of keys(first).map((key, i) => [key, keys(second)[i]])) {
        // Good for this load only: never stored, never the same in another load
        expect(a.startsWith(SESSION_AVATAR_PREFIX)).toBe(true);
        expect(a).not.toBe(b);
      }
      // Someone with a number is still known by it, whoever the owner is
      expect(first.people!["viber:3"].avatarKey).toBe(BOB);
    }
  });

  it("with the roles swapped, the header is the owner's: name, number and picture", async () => {
    useMessageStore.getState().setExportData(loadExport());
    renderApp();
    await waitFor(() => useMessageStore.getState().selectedConversationId !== null, "a selection");
    useMessageStore.getState().selectConversation(DIRECT);
    await waitFor(() => document.querySelector("[data-header-subtitle]") !== null, "the header");
    const header = () => document.querySelector<HTMLElement>("[data-message-header]")!;
    expect(header().querySelector("[data-avatar-key]")?.getAttribute("data-avatar-key")).toBe(ALICE);

    useMessageStore.getState().toggleRoleSwap(DIRECT);
    await waitFor(
      () => header().querySelector("[data-header-title]")?.textContent === "Me Synthetic",
      "the owner's name",
    );
    expect(header().querySelector("[data-header-subtitle]")?.textContent).toBe("+10000000001");
    // So a picture chosen here is the owner's, not Alice's
    expect(header().querySelector("[data-avatar-key]")?.getAttribute("data-avatar-key")).toBe(ME);
    expect(header().querySelector("[aria-label='Picture of Me Synthetic']")).not.toBeNull();
  });
});

describe("the copy-link button", () => {
  it("has a place of its own after the heart, not over it", async () => {
    const chat = loadExport();
    useMessageStore.getState().setExportData(chat);
    const conversation = chat.conversations.find((c) => c.id === DIRECT)!;
    const [message] = processForDisplay(viberSource, conversation.messages.filter((m) => m.id === "101"), {
      ownerId: chat.ownerId,
      swapped: false,
      mediaFiles: chat.mediaFiles,
    });
    renderInApp(
      <div data-bubble-for="101">
        <MessageBubble message={message} showSender showTimestamp onCopyLink={async () => true} />
      </div>,
    );
    await waitFor(
      () => document.querySelector('[data-bubble-for="101"] .chatlens-copy-link') !== null,
      "the button",
    );
    const heart = bubble("101").querySelector("[data-viber-heart]")!;
    const link = bubble("101").querySelector<HTMLElement>(".chatlens-copy-link")!;
    // Beside the heart in the same row, not absolutely placed on top of it
    expect(link.style.position).not.toBe("absolute");
    expect(heart.parentElement).toBe(link.parentElement);
    expect(heart.compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe("a Viber quote", () => {
  const LONG = Array.from({ length: 10 }, (_, i) => `Synthetic line ${i + 1}`).join("\n") + "\nthe needle";
  // Alice's first message becomes long, and the owner's reply (102) quotes all of it
  const longQuote = (data: ViberExport) => {
    const messages = data.chats.find((c) => c.id === 10)!.messages;
    messages.find((m) => m.id === 101)!.text = LONG;
    messages.find((m) => m.id === 102)!.replyTo = { text: LONG, messageId: 101 };
  };

  async function renderReply(searchQuery = "") {
    const chat = loadExport(longQuote);
    useMessageStore.getState().setExportData(chat);
    const conversation = chat.conversations.find((c) => c.id === DIRECT)!;
    const [reply] = processForDisplay(
      viberSource,
      conversation.messages.filter((m) => m.id === "102"),
      { ownerId: chat.ownerId, swapped: false, mediaFiles: chat.mediaFiles },
    );
    renderInApp(<MessageBubble message={reply} showSender showTimestamp searchQuery={searchQuery} />);
    await waitFor(() => document.querySelector("[data-viber-quote]") !== null, "the quote");
    return document.querySelector<HTMLElement>("[data-viber-quote]")!;
  }
  const isClamped = (element: Element) =>
    element.hasAttribute("data-line-clamp") || /line-clamp/.test(element.getAttribute("style") ?? "");

  it("is a panel at the top of the bubble: the author in bold, then their text, cut to a few lines", async () => {
    const quote = await renderReply();
    expect(document.querySelector("[data-viber-bubble]")!.firstElementChild).toBe(quote);
    expect(quote.querySelector("[data-quote-author]")?.textContent).toBe("Alice Example");
    const text = quote.querySelector("[data-quote-text]")!;
    expect(text.textContent).toBe(LONG);
    expect(isClamped(text)).toBe(true);
    // (Its colours and bar are checked in a real browser: e2e/viberLook.spec.ts)
  });

  it("is found by search, marked, and shown whole so the match can be seen", async () => {
    const chat = loadExport(longQuote);
    const conversation = chat.conversations.find((c) => c.id === DIRECT)!;
    const shown = processForDisplay(viberSource, conversation.messages, {
      ownerId: chat.ownerId,
      swapped: false,
      mediaFiles: chat.mediaFiles,
    });
    // The quoted message and the reply that quotes it
    expect(filterMessages(shown, "needle").map((m) => m.id).sort()).toEqual(["101", "102"]);

    const quote = await renderReply("needle");
    const text = quote.querySelector("[data-quote-text]")!;
    expect(isClamped(text)).toBe(false);
    expect(text.querySelector("mark")?.textContent).toBe("needle");
    expect(text.textContent).toBe(LONG);
  });

  it("is rendered as text, whatever it contains", async () => {
    const chat = loadExport((data) => {
      const messages = data.chats.find((c) => c.id === 10)!.messages;
      messages.find((m) => m.id === 102)!.replyTo = { text: "<img src=x onerror=alert(1)> words" };
    });
    useMessageStore.getState().setExportData(chat);
    const conversation = chat.conversations.find((c) => c.id === DIRECT)!;
    const [reply] = processForDisplay(
      viberSource,
      conversation.messages.filter((m) => m.id === "102"),
      { ownerId: chat.ownerId, swapped: false, mediaFiles: chat.mediaFiles },
    );
    renderInApp(<MessageBubble message={reply} showSender showTimestamp />);
    await waitFor(() => document.querySelector("[data-viber-quote]") !== null, "the quote");
    const quote = document.querySelector("[data-viber-quote]")!;
    expect(quote.querySelector("img")).toBeNull();
    expect(quote.querySelector("[data-quote-text]")?.textContent).toContain("<img src=x");
    // Not in the export: no author to name, and nowhere to jump
    expect(quote.querySelector("[data-quote-author]")).toBeNull();
    expect(quote.getAttribute("role")).toBeNull();
  });
});

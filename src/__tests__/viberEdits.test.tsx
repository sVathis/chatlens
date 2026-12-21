import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { MessageBubble } from "../components/Message/MessageBubble";
import type { ChatExport } from "../model/chat";
import { processForDisplay } from "../sources";
import { viberSource } from "../sources/viber";
import { textSimilarity } from "../sources/viber/edits";
import type { ViberExport, ViberMessage } from "../sources/viber/types";
import { useMessageStore } from "../store/messageStore";
import {
  findRawMessageIndex,
  getCoverIndex,
  getRequiredMessageCount,
  resolveDisplayedMessage,
} from "../utils/messageLocator";
import { filterMessages } from "../utils/messageSearch";
import { installLayout } from "./fixtures/layout";
import { renderInApp, unmountApp, waitFor } from "./fixtures/renderApp";

const initialState = useMessageStore.getState();
let uninstallLayout: () => void;
beforeAll(() => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = false;
  uninstallLayout = installLayout();
});
afterAll(() => uninstallLayout());
beforeEach(() => useMessageStore.setState(initialState, true));
afterEach(unmountApp);

const START = Date.UTC(2026, 7, 9, 9, 0, 0);
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

// Synthetic wordings of one long message: the first and the last say the same
const FINAL = "A synthetic message that is long enough to be told from a short one, about nothing at all.";
const TYPO = "A synthetic mesage that is long enuogh to be told from a short one, about nothing at all.";
const TYPO_2 = "A synthetic message that is long enuogh to be told from a short one, about nothing at all.";

type Extra = Partial<ViberMessage>;
const alice = (id: number, at: number, text: string, extra: Extra = {}): ViberMessage => ({
  id,
  timestamp: START + at,
  authorId: 2,
  outgoing: false,
  kind: "text",
  text,
  ...extra,
});
const me = (id: number, at: number, text: string, extra: Extra = {}): ViberMessage => ({
  ...alice(id, at, text, extra),
  authorId: 1,
  outgoing: true,
});
const EDITED = { edited: true };

function chatOf(messages: ViberMessage[]): ChatExport {
  const data: ViberExport = {
    format: "viberpc-export",
    version: 1,
    exportedAt: "2026-12-01T00:00:00Z",
    self: { contactIds: [1], name: "Me Synthetic", number: "+10000000001" },
    contacts: {
      "1": { name: "Me Synthetic", number: "+10000000001" },
      "2": { name: "Alice Example", number: "+10000000002" },
    },
    chats: [{ id: 10, title: "Alice Example", type: "direct", memberIds: [2], messages }],
  };
  return viberSource.fromJson(data);
}

/** What the chat shows, oldest first. */
function show(messages: ViberMessage[], limit?: number) {
  const chat = chatOf(messages);
  const conversation = chat.conversations[0];
  const shown = processForDisplay(viberSource, conversation.messages, {
    ownerId: chat.ownerId,
    swapped: false,
    limit,
  });
  return { chat, conversation, shown, ids: shown.map((m) => m.id).reverse() };
}

/** As Viber kept the message in the owner's screenshot: sent, then edited three times. */
const FOUR_RECORDS = [
  alice(204, 0, FINAL),
  alice(203, MINUTE, "Something else, said in between."),
  alice(202, 1.3 * MINUTE, TYPO, EDITED),
  alice(201, 1.6 * MINUTE, TYPO_2, EDITED),
  alice(200, 1.9 * MINUTE, FINAL, EDITED),
];

describe("a Viber message kept once for each edit", () => {
  it("is shown once, when it was sent, marked edited, with each edit and its time", () => {
    const { shown, ids } = show(FOUR_RECORDS);
    expect(ids).toEqual(["204", "203"]);
    const message = shown.find((m) => m.id === "204")!;
    expect(message.timestamp).toBe(new Date(START).toISOString());
    expect(message.edited).toBe(true);
    expect(message.content).toBe(FINAL);
    expect(message.mergedIds).toEqual(["202", "201", "200"]);
    expect(message.edits).toEqual([
      { timestamp: new Date(START + 1.3 * MINUTE).toISOString(), text: TYPO },
      { timestamp: new Date(START + 1.6 * MINUTE).toISOString(), text: TYPO_2 },
      { timestamp: new Date(START + 1.9 * MINUTE).toISOString(), text: FINAL },
    ]);
    // What was said in between is a message of its own, untouched
    const between = shown.find((m) => m.id === "203")!;
    expect(between.edited).toBeUndefined();
    expect(between.edits).toBeUndefined();
  });

  it("is the same however much of the chat is loaded", () => {
    const all = show(FOUR_RECORDS).shown;
    for (let limit = 1; limit <= FOUR_RECORDS.length; limit++) {
      const part = show(FOUR_RECORDS, limit).shown;
      // The newest records are its edits: nothing is shown for them until the message is
      expect(part).toEqual(all.slice(0, part.length));
    }
    expect(show(FOUR_RECORDS, 3).ids).toEqual([]);
    expect(show(FOUR_RECORDS, 4).ids).toEqual(["203"]);
  });

  it("is where a link to any of its records leads", () => {
    const { conversation, shown } = show(FOUR_RECORDS);
    for (const id of ["202", "201", "200"]) {
      const index = findRawMessageIndex(conversation.messages, id);
      expect(
        resolveDisplayedMessage(conversation.messages, index, shown, conversation.messages.length, viberSource.typeOf),
      ).toEqual({ status: "merged", displayId: "204" });
    }
  });

  it("is where a link to an edit record leads, however far back the message is", () => {
    const said = Array.from({ length: 80 }, (_, i) => alice(1000 + i, HOUR + i * MINUTE, `Synthetic filler ${i}.`));
    const records = [alice(1, 0, FINAL), ...said, alice(2, 3 * HOUR, FINAL, EDITED)];
    const { conversation } = show(records);
    const messages = conversation.messages;
    const index = findRawMessageIndex(messages, "2");
    const cover = getCoverIndex(messages, index, viberSource.shownWith);
    expect(cover).toBe(findRawMessageIndex(messages, "1"));
    expect(getCoverIndex(messages, findRawMessageIndex(messages, "1000"), viberSource.shownWith)).toBe(
      findRawMessageIndex(messages, "1000"),
    );

    // The link's own context doesn't reach the message: it is still loading, not hidden
    const near = getRequiredMessageCount(index, messages.length);
    expect(near).toBeLessThanOrEqual(cover);
    const nearShown = show(records, near).shown;
    expect(resolveDisplayedMessage(messages, index, nearShown, near, viberSource.typeOf, cover)).toEqual({ status: "loading" });

    const far = getRequiredMessageCount(cover, messages.length);
    expect(
      resolveDisplayedMessage(messages, index, show(records, far).shown, far, viberSource.typeOf, cover),
    ).toEqual({ status: "merged", displayId: "1" });
  });

  it("is found by a word that only an earlier wording has", () => {
    const { shown } = show(FOUR_RECORDS);
    expect(filterMessages(shown, "enuogh").map((m) => m.id)).toEqual(["204"]);
    expect(filterMessages(shown, "mesage that").map((m) => m.id)).toEqual(["204"]);
    expect(filterMessages(shown, "not in any of them")).toEqual([]);
  });

  it("keeps a reaction given to one of its edit records", () => {
    const records = structuredClone(FOUR_RECORDS);
    records[4].reactions = { self: "\u2764\ufe0f" };
    const chat = chatOf(records);
    const conversation = chat.conversations[0];
    const shown = processForDisplay(
      viberSource,
      conversation.messages,
      { ownerId: chat.ownerId, swapped: false },
      conversation.reactions,
    );
    expect(shown.find((m) => m.id === "204")?.reactions?.length).toBe(1);
  });

  it("shows the message's own reactions, not those an edit record may have copied", () => {
    // An edit record can be a copy of the message, reactions and all: adding them would count twice
    const records = structuredClone(FOUR_RECORDS);
    records[0].reactions = { others: { "2": 1 } };
    records[4].reactions = { others: { "2": 1, "1": 1 } };
    const chat = chatOf(records);
    const conversation = chat.conversations[0];
    const shown = processForDisplay(
      viberSource,
      conversation.messages,
      { ownerId: chat.ownerId, swapped: false },
      conversation.reactions,
    );
    expect(shown.find((m) => m.id === "204")?.reactions).toEqual([
      { emoji: "\u2764\ufe0f", count: 1 },
    ]);
  });

  it("is folded when its only edit record says what it says", () => {
    const { shown, ids } = show([alice(1, 0, FINAL), alice(2, 5 * MINUTE, FINAL, EDITED)]);
    expect(ids).toEqual(["1"]);
    expect(shown[0].edits).toHaveLength(1);
  });

  it("is folded for the owner's messages and for links as well", () => {
    const link = { kind: "link", link: { url: "https://example.com/" } };
    const { ids } = show([
      me(1, 0, FINAL),
      me(2, MINUTE, FINAL, EDITED),
      alice(3, 2 * MINUTE, "https://example.com/ a synthetic link with words around it", link),
      alice(4, 3 * MINUTE, "https://example.com/ a synthetic link with words around it", { ...link, ...EDITED }),
    ]);
    expect(ids).toEqual(["1", "3"]);
  });
});

describe("what is not folded, because it may be two messages", () => {
  const idsOf = (messages: ViberMessage[]) => show(messages).ids;

  it("the same text sent twice, with no edit mark", () => {
    expect(idsOf([alice(1, 0, FINAL), alice(2, MINUTE, FINAL)])).toEqual(["1", "2"]);
  });

  it("an edited message on its own, as most are", () => {
    const { shown, ids } = show([alice(1, 0, "Something."), alice(2, MINUTE, FINAL, EDITED)]);
    expect(ids).toEqual(["1", "2"]);
    expect(shown[0].edited).toBe(true);
    expect(shown[0].edits).toBeUndefined();
    expect(shown[0].mergedIds).toBeUndefined();
  });

  it("the same text from someone else", () => {
    expect(idsOf([alice(1, 0, FINAL), me(2, MINUTE, FINAL, EDITED)])).toEqual(["1", "2"]);
  });

  it("an edit record before the message it would belong to", () => {
    expect(idsOf([alice(1, 0, FINAL, EDITED), alice(2, MINUTE, FINAL)])).toEqual(["1", "2"]);
  });

  it("a short text said again more than an hour later", () => {
    expect(idsOf([alice(1, 0, "ok then"), alice(2, HOUR + MINUTE, "ok then", EDITED)])).toEqual(["1", "2"]);
    // Within the hour it is taken for the edit it most likely is
    expect(idsOf([alice(1, 0, "ok then"), alice(2, 59 * MINUTE, "ok then", EDITED)])).toEqual(["1"]);
  });

  it("a long text more than a day later, though hours later it is folded", () => {
    expect(idsOf([alice(1, 0, FINAL), alice(2, 25 * HOUR, FINAL, EDITED)])).toEqual(["1", "2"]);
    expect(idsOf([alice(1, 0, FINAL), alice(2, 5 * HOUR, FINAL, EDITED)])).toEqual(["1"]);
  });

  it("another edited message sent in between, which says something else", () => {
    const { shown, ids } = show([
      alice(1, 0, FINAL),
      alice(2, MINUTE, "An unrelated synthetic message that was edited where it stands.", EDITED),
      alice(3, 2 * MINUTE, FINAL, EDITED),
    ]);
    expect(ids).toEqual(["1", "2"]);
    expect(shown.find((m) => m.id === "1")?.mergedIds).toEqual(["3"]);
  });

  it("a near copy that no record matches to the letter", () => {
    expect(idsOf([alice(1, 0, FINAL), alice(2, MINUTE, TYPO, EDITED)])).toEqual(["1", "2"]);
  });

  it("an edited record in between that is only somewhat like the message", () => {
    const LIKE = "A synthetic message, long enough that it is told from others, and about something else.";
    expect(textSimilarity(FINAL, LIKE)).toBeGreaterThan(0.6);
    expect(textSimilarity(FINAL, LIKE)).toBeLessThan(0.8);
    expect(
      idsOf([alice(1, 0, FINAL), alice(2, MINUTE, LIKE, EDITED), alice(3, 2 * MINUTE, FINAL, EDITED)]),
    ).toEqual(["1", "2"]);
  });

  it("a near copy before something else said and edited, going back from the last edit", () => {
    const { shown, ids } = show([
      alice(1, 0, FINAL),
      alice(2, MINUTE, TYPO, EDITED),
      alice(3, 2 * MINUTE, "An unrelated synthetic message that was edited where it stands.", EDITED),
      alice(4, 3 * MINUTE, TYPO_2, EDITED),
      alice(5, 4 * MINUTE, FINAL, EDITED),
    ]);
    expect(ids).toEqual(["1", "2", "3"]);
    expect(shown.find((m) => m.id === "1")?.mergedIds).toEqual(["4", "5"]);
  });

  it("a near copy after the last edit, or between two messages it could belong to", () => {
    expect(
      idsOf([alice(1, 0, FINAL), alice(2, MINUTE, FINAL, EDITED), alice(3, 2 * MINUTE, TYPO, EDITED)]),
    ).toEqual(["1", "3"]);
    // Two messages a letter apart, each with its own last edit after the near copy
    expect(
      idsOf([
        alice(1, 0, FINAL),
        alice(2, MINUTE, TYPO_2),
        alice(3, 2 * MINUTE, TYPO, EDITED),
        alice(4, 3 * MINUTE, FINAL, EDITED),
        alice(5, 4 * MINUTE, TYPO_2, EDITED),
      ]),
    ).toEqual(["1", "2", "3"]);
  });

  it("a photo sent again with the same caption", () => {
    const photo = { kind: "image", caption: "A synthetic caption", text: undefined };
    expect(idsOf([alice(1, 0, "", photo), alice(2, MINUTE, "", { ...photo, ...EDITED })])).toEqual(["1", "2"]);
  });
});

describe("how alike two texts are", () => {
  it("is 1 for the same text, high for a typo, low for different words", () => {
    expect(textSimilarity(FINAL, FINAL)).toBe(1);
    expect(textSimilarity(FINAL, TYPO)).toBeGreaterThan(0.9);
    expect(textSimilarity(FINAL, "An unrelated synthetic message that was edited where it stands.")).toBeLessThan(0.6);
    expect(textSimilarity("a", "a b")).toBe(0);
  });
});

describe("the Viber bubble of a message with its edits", () => {
  async function renderFolded() {
    const { chat, shown } = show(FOUR_RECORDS);
    useMessageStore.getState().setExportData(chat);
    const message = shown.find((m) => m.id === "204")!;
    renderInApp(<MessageBubble message={message} showSender showTimestamp />);
    await waitFor(() => document.querySelector("[data-viber-bubble]") !== null, "the bubble");
  }

  it("says Edited on a button that lists each edit, the last one marked as shown", async () => {
    await renderFolded();
    const edited = document.querySelector<HTMLElement>("[data-bubble-time] [data-edited]")!;
    expect(edited.tagName).toBe("BUTTON");
    expect(edited.textContent).toBe("Edited");
    expect(edited.title).toBe("Edited 3 times: show each edit");
    expect(document.querySelector("[data-edit-history]")).toBeNull();

    edited.click();
    await waitFor(() => document.querySelector("[data-edit-history]") !== null, "the list of edits");
    const versions = [...document.querySelectorAll("[data-edit-history] [data-edit-version]")];
    expect(versions).toHaveLength(3);
    expect(versions[0].textContent).toContain(TYPO);
    expect(versions[1].textContent).toContain(TYPO_2);
    expect(versions[2].textContent).toContain(FINAL);
    expect(versions[2].textContent).toContain("(as shown)");
    expect(versions[0].textContent).not.toContain("(as shown)");
    expect(document.querySelector("[data-edit-history]")?.textContent).toContain("Edited 3 times");
  });

  it("says Edited in plain words on a message with no recorded edits", async () => {
    const { chat, shown } = show([alice(1, 0, FINAL, EDITED)]);
    useMessageStore.getState().setExportData(chat);
    renderInApp(<MessageBubble message={shown[0]} showSender showTimestamp />);
    await waitFor(() => document.querySelector("[data-viber-bubble]") !== null, "the bubble");
    const edited = document.querySelector<HTMLElement>("[data-bubble-time] [data-edited]")!;
    expect(edited.tagName).toBe("SPAN");
  });
});

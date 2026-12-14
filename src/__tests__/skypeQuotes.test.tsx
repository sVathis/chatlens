import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { MessageBubble } from "../components/Message/MessageBubble";
import { formatSkypeQuoteTime } from "../look/skype";
import { getMessagePreview, processMessages } from "../sources/skype/messageProcessor";
import { extractQuote } from "../sources/skype/quote";
import type { Message } from "../sources/skype/types";
import { useMessageStore } from "../store/messageStore";
import { installLayout } from "./fixtures/layout";
import { renderInApp, unmountApp, waitFor } from "./fixtures/renderApp";
import {
  CONVERSATION_ID,
  OTHER_ID,
  OWNER_ID,
  createSyntheticExport,
} from "./fixtures/syntheticExport";

const initialState = useMessageStore.getState();
let uninstallLayout: () => void;

beforeAll(() => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = false;
  uninstallLayout = installLayout();
});
afterAll(() => uninstallLayout());
beforeEach(() => {
  useMessageStore.setState(initialState, true);
  window.history.replaceState(null, "", "/");
  useMessageStore.getState().setExportData(createSyntheticExport(30).chatExport);
});
afterEach(unmountApp);

// Local times, so the expectations don't depend on the machine's time zone
const QUOTED_AT = new Date(2023, 4, 23, 18, 26);
const REPLY_AT = new Date(2023, 4, 24, 18, 51);
const seconds = (date: Date) => Math.floor(date.getTime() / 1000);

/** A reply as Skype writes it: the quote, with its legacy parts, then the reply. */
const reply = (quoted: string, answer: string, attributes = "") =>
  `<quote author="live:.cid.synthetic-owner" authorname="Synthetic Owner" timestamp="${seconds(QUOTED_AT)}" ` +
  `conversation="${CONVERSATION_ID}" messageid="100" cuid="123"${attributes}>` +
  `<legacyquote>[${seconds(QUOTED_AT)}] Synthetic Owner: </legacyquote>${quoted}` +
  `<legacyquote>\n\n&lt;&lt;&lt; </legacyquote></quote>${answer}`;

const message = (id: string, from: string, content: string, at = REPLY_AT): Message => ({
  id,
  displayName: from === OWNER_ID ? "Synthetic Owner" : "Synthetic Other",
  originalarrivaltime: at.toISOString(),
  messagetype: "RichText",
  version: 1,
  content,
  conversationid: CONVERSATION_ID,
  from,
});

describe("a Skype quote in a message's content", () => {
  it("is taken out of the text, with its author, time and message", () => {
    const { quote, rest } = extractQuote(reply("Quoted words", "The answer"));
    expect(rest).toBe("The answer");
    expect(quote).toEqual({
      text: "Quoted words",
      author: "Synthetic Owner",
      timestamp: new Date(seconds(QUOTED_AT) * 1000).toISOString(),
      messageId: "100",
    });
  });

  it("is plain text: entities decoded, emoji and tags reduced to their text", () => {
    const { quote } = extractQuote(
      reply('Tom &amp; Jerry &lt;3 <ss type="smile">:)</ss> <b>bold</b><script>alert(1)</script>', "x"),
    );
    expect(quote?.text).toContain("Tom & Jerry <3");
    expect(quote?.text).toContain("bold");
    expect(quote?.text).not.toContain("<b>");
  });

  it("falls back to the author's ID, and leaves out a time it can't read", () => {
    const content =
      '<quote author="live:someone" timestamp="soon"><legacyquote>[x] y: </legacyquote>Words</quote>Answer';
    expect(extractQuote(content).quote).toEqual({ text: "Words", author: "live:someone" });
  });

  it("leaves messages without a quote alone", () => {
    expect(extractQuote("Just text")).toEqual({ rest: "Just text" });
    expect(extractQuote("")).toEqual({ rest: "" });
  });

  it("keeps a quote in the middle of a message as text, without its legacy parts", () => {
    const { quote, rest } = extractQuote(`Before ${reply("Quoted words", "after")}`);
    expect(quote).toBeUndefined();
    expect(rest).toBe("Before Quoted wordsafter");
  });
});

describe("a Skype reply in the viewer's model", () => {
  const original = message("100", OWNER_ID, "Quoted words", QUOTED_AT);

  it("carries the quote, and its text is only the reply", () => {
    const [shown] = processMessages([message("200", OTHER_ID, reply("Quoted words", "The answer")), original], OWNER_ID);
    expect(shown.content).toBe("The answer");
    expect(shown.content).not.toContain("Synthetic Owner:");
    expect(shown.quote).toMatchObject({ text: "Quoted words", author: "Synthetic Owner", messageId: "100" });
  });

  it("points at the quoted message only when it is in the conversation", () => {
    const [shown] = processMessages([message("200", OTHER_ID, reply("Quoted words", "The answer"))], OWNER_ID);
    expect(shown.quote?.text).toBe("Quoted words");
    expect(shown.quote?.messageId).toBeUndefined();
  });

  it("is previewed by the reply, not the quote", () => {
    const preview = getMessagePreview(message("200", OTHER_ID, reply("Quoted words", "The answer")), OWNER_ID);
    expect(preview).toBe("The answer");
  });
});

describe("the time under a Skype quote", () => {
  const at = (day: number, hour: number, minute: number) => new Date(2023, 4, day, hour, minute).toISOString();

  it("is relative to the reply: the time, 'Yesterday at', or the date", () => {
    expect(formatSkypeQuoteTime(at(24, 18, 26), at(24, 18, 51))).toBe("6:26 PM");
    expect(formatSkypeQuoteTime(at(23, 18, 26), at(24, 18, 51))).toBe("Yesterday at 6:26 PM");
    // Just before midnight and just after it are still a day apart
    expect(formatSkypeQuoteTime(at(23, 23, 59), at(24, 0, 1))).toBe("Yesterday at 11:59 PM");
    expect(formatSkypeQuoteTime(at(20, 18, 26), at(24, 18, 51))).toBe("20 May 2023, 6:26 PM");
    expect(formatSkypeQuoteTime("not a date", at(24, 18, 51))).toBe("");
  });
});

describe("a Skype reply on screen", () => {
  async function render(messages: Message[]) {
    const [shown] = processMessages(messages, OWNER_ID);
    useMessageStore.getState().selectConversation(CONVERSATION_ID);
    renderInApp(<MessageBubble message={shown} showSender showTimestamp />);
    await waitFor(() => document.querySelector("[data-skype-quote]") !== null, "the quote");
    return document.querySelector<HTMLElement>("[data-skype-quote]")!;
  }

  it("shows the quote above the reply: its text, then who wrote it and when", async () => {
    const quote = await render([message("200", OTHER_ID, reply("Quoted words", "The answer"))]);
    expect(quote.querySelector("[data-quote-text]")?.textContent).toBe("Quoted words");
    expect(quote.querySelector("[data-quote-meta]")?.textContent).toBe(
      "Synthetic Owner, Yesterday at 6:26 PM",
    );
    const bubble = document.querySelector("[data-skype-bubble]")!;
    expect(bubble.textContent).toContain("The answer");
    expect(bubble.textContent).not.toContain(`[${seconds(QUOTED_AT)}]`);
    expect(bubble.textContent).not.toContain("<<<");
    // The quote comes first in the bubble
    expect(bubble.firstElementChild).toBe(quote);
    // Not in the conversation: not a button
    expect(quote.getAttribute("role")).toBeNull();
  });

  it("jumps to the quoted message when it is in the conversation", async () => {
    const quote = await render([
      message("200", OTHER_ID, reply("Quoted words", "The answer")),
      message("100", OWNER_ID, "Quoted words", QUOTED_AT),
    ]);
    expect(quote.getAttribute("role")).toBe("button");
    expect(quote.getAttribute("data-quote-id")).toBe("100");
    quote.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    // (The store resolves the request against the loaded export; what was asked is enough here)
    await waitFor(() => useMessageStore.getState().requestedDeepLink?.messageId === "100", "the jump");
    expect(useMessageStore.getState().requestedDeepLink).toMatchObject({
      conversationId: CONVERSATION_ID,
      messageId: "100",
    });
  });

  it("never renders markup from the quoted text", async () => {
    const quote = await render([
      message("200", OTHER_ID, reply("&lt;img src=x onerror=alert(1)&gt; text", "The answer")),
    ]);
    expect(quote.querySelector("img")).toBeNull();
    expect(quote.querySelector("[data-quote-text]")?.textContent).toContain("<img src=x");
  });
});

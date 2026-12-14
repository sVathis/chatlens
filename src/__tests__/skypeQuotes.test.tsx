import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { MessageBubble } from "../components/Message/MessageBubble";
import { formatSkypeQuoteTime } from "../look/skype";
import { getMessagePreview, processMessages } from "../sources/skype/messageProcessor";
import { extractQuote } from "../sources/skype/quote";
import type { Message } from "../sources/skype/types";
import { useMessageStore } from "../store/messageStore";
import { filterMessages, findMatchingMessageIndices, splitSearchMatches } from "../utils/messageSearch";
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
      conversationId: CONVERSATION_ID,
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

describe("searching replies", () => {
  const replyMessage = message("200", OTHER_ID, reply("Please send the invoice tomorrow.", "I will."));

  it("finds a reply by a word of the message it quotes", () => {
    const shown = processMessages([replyMessage], OWNER_ID);
    expect(filterMessages(shown, "invoice")).toHaveLength(1);
    expect(findMatchingMessageIndices(shown, "INVOICE")).toEqual([0]);
    expect(filterMessages(shown, "will")).toHaveLength(1);
    expect(filterMessages(shown, "absent")).toHaveLength(0);
  });

  it("marks the match inside the quote, as text, and leaves the reply unmarked", async () => {
    const [shown] = processMessages([replyMessage], OWNER_ID);
    renderInApp(<MessageBubble message={shown} showSender showTimestamp searchQuery="invoice" />);
    await waitFor(() => document.querySelector("[data-skype-quote] mark") !== null, "the mark");
    const marks = document.querySelectorAll("[data-skype-bubble] mark");
    expect(marks).toHaveLength(1);
    expect(marks[0].textContent).toBe("invoice");
    expect(marks[0].closest("[data-quote-text]")).not.toBeNull();
    // The whole quote still reads as it did
    expect(document.querySelector("[data-quote-text]")?.textContent).toBe(
      "Please send the invoice tomorrow.",
    );
  });

  it("cuts text into matches without reading it as HTML or as a pattern", () => {
    expect(splitSearchMatches("a <b>.x</b> A", "a")).toEqual([
      { text: "a", match: true },
      { text: " <b>.x</b> ", match: false },
      { text: "A", match: true },
    ]);
    // A dot in the search is a dot
    expect(splitSearchMatches("axb a.b", "a.b").filter((part) => part.match)).toEqual([
      { text: "a.b", match: true },
    ]);
    expect(splitSearchMatches("text", "  ")).toEqual([{ text: "text", match: false }]);
  });
});

describe("a reply to a photo or file", () => {
  const photo = (id: string, name: string) =>
    `<URIObject type="Picture.1" uri="https://api.asm.skype.com/v1/objects/${id}" url_thumbnail="https://api.asm.skype.com/v1/objects/${id}/views/imgt1">` +
    `To view this shared photo, go to: <a href="https://login.skype.com/login/sso?go=x">link</a>` +
    `<OriginalName v="${name}"></OriginalName></URIObject>`;
  const media = new Map([["0-weu-d1-quoted.1.png", new File(["x"], "0-weu-d1-quoted.1.png")]]);

  it("stays a text message: the quoted photo doesn't replace the reply", () => {
    const content = reply(photo("0-weu-d1-quoted", "holiday.png"), "Nice picture!");
    const [shown] = processMessages([message("200", OTHER_ID, content)], OWNER_ID, false, media);
    expect(shown.type).toBe("text");
    expect(shown.mediaUrl).toBeUndefined();
    expect(shown.content).toBe("Nice picture!");
    // The quote names the photo, not the "to view this photo" text of its markup
    expect(shown.quote?.text).toBe("\u{1F4CE} holiday.png");
  });

  it("keeps the quote when the reply itself is a photo", async () => {
    const content = reply("Quoted words", photo("0-weu-d1-quoted", "answer.png"));
    const [shown] = processMessages([message("200", OTHER_ID, content)], OWNER_ID, false, media);
    expect(shown.type).toBe("media");
    expect(shown.mediaUrl).toBe("0-weu-d1-quoted");
    expect(shown.quote?.text).toBe("Quoted words");

    renderInApp(<MessageBubble message={shown} showSender showTimestamp />);
    await waitFor(() => document.querySelector("[data-skype-media]") !== null, "the photo");
    expect(document.querySelector("[data-skype-media] [data-quote-text]")?.textContent).toBe(
      "Quoted words",
    );
  });
});

describe("a quote of a message that was itself a reply", () => {
  const nested =
    '<quote author="live:alice" authorname="Alice" timestamp="1684942000" messageid="2">' +
    "<legacyquote>[1684942000] Alice: </legacyquote>" +
    '<quote author="live:bob" authorname="Bob" timestamp="1684941000" messageid="1">' +
    "<legacyquote>[1684941000] Bob: </legacyquote>Bob's original<legacyquote>\n\n&lt;&lt;&lt; </legacyquote></quote>" +
    "Alice's answer<legacyquote>\n\n&lt;&lt;&lt; </legacyquote></quote>My reply";

  it("quotes the outer message's own words, by its author, and keeps the reply apart", () => {
    const { quote, rest } = extractQuote(nested);
    expect(quote?.author).toBe("Alice");
    expect(quote?.text).toBe("Alice's answer");
    expect(quote?.messageId).toBe("2");
    // Bob's words aren't put in Alice's mouth, and Alice's aren't made part of the reply
    expect(quote?.text).not.toContain("Bob");
    expect(rest).toBe("My reply");
  });

  it("treats tags that don't balance as text, attributing nothing", () => {
    const broken = '<quote authorname="Alice">Alice says<quote authorname="Bob">Bob says</quote>My reply';
    const { quote, rest } = extractQuote(broken);
    expect(quote).toBeUndefined();
    expect(rest).toBe("Alice saysBob saysMy reply");
    expect(extractQuote("Stray</quote> text")).toEqual({ rest: "Stray text" });
  });
});

describe("where a quote points", () => {
  const original = message("100", OWNER_ID, "Quoted words", QUOTED_AT);
  const quoting = (attributes: string) =>
    message(
      "200",
      OTHER_ID,
      `<quote authorname="Synthetic Owner" messageid="100"${attributes}>Quoted words</quote>The answer`,
    );
  const target = (attributes: string) =>
    processMessages([quoting(attributes), original], OWNER_ID)[0].quote?.messageId;
  const time = ` timestamp="${seconds(QUOTED_AT)}"`;

  it("is the local message when the conversation and the time are its own", () => {
    expect(target(`${time} conversation="${CONVERSATION_ID}"`)).toBe("100");
    // The other person's client names a chat between two people after the owner
    expect(target(`${time} conversation="${OWNER_ID}"`)).toBe("100");
    // With or without the ID's type prefix
    expect(target(`${time} conversation="${CONVERSATION_ID.replace(/^\d+:/, "")}"`)).toBe("100");
    expect(target(time)).toBe("100");
  });

  it("is nowhere when the quote is of another conversation, even with an ID used here", () => {
    expect(target(`${time} conversation="19:another.thread@thread.skype"`)).toBeUndefined();
  });

  it("is nowhere when the quote's time isn't the local message's", () => {
    const hourEarlier = ` timestamp="${seconds(QUOTED_AT) - 3600}"`;
    expect(target(`${hourEarlier} conversation="${CONVERSATION_ID}"`)).toBeUndefined();
  });

  it("is nowhere when the quote gives nothing to check it by", () => {
    expect(target("")).toBeUndefined();
    // The quote itself is still shown
    expect(processMessages([quoting(""), original], OWNER_ID)[0].quote?.text).toBe("Quoted words");
  });
});

describe("a quote in a message of a dedicated media type", () => {
  const object = (id: string, name: string, type = "Picture.1") =>
    `<URIObject type="${type}" uri="https://api.asm.skype.com/v1/objects/${id}">` +
    `<OriginalName v="${name}"></OriginalName><FileSize v="2048"></FileSize></URIObject>`;
  const media = new Map([
    ["0-weu-d1-own.1.png", new File(["x"], "0-weu-d1-own.1.png")],
    ["0-weu-d1-quoted.1.png", new File(["x"], "0-weu-d1-quoted.1.png")],
  ]);
  const typed = (messagetype: string, content: string): Message => ({
    ...message("200", OTHER_ID, content),
    messagetype,
  });

  it.each(["RichText/UriObject", "RichText/Media_Video"])(
    "%s carries its own attachment, not the quoted one, and keeps the quote",
    (messagetype) => {
      const content = reply(object("0-weu-d1-quoted", "quoted.png"), object("0-weu-d1-own", "own.png"));
      const [shown] = processMessages([typed(messagetype, content)], OWNER_ID, false, media);
      expect(shown.type).toBe("media");
      expect(shown.mediaUrl).toBe("0-weu-d1-own");
      expect(shown.quote).toMatchObject({ text: "\u{1F4CE} quoted.png", author: "Synthetic Owner" });
      // And in the conversation list
      expect(getMessagePreview(typed(messagetype, content), OWNER_ID)).toContain("own.png");
      expect(getMessagePreview(typed(messagetype, content), OWNER_ID)).not.toContain("quoted.png");
    },
  );

  it("RichText/Media_GenericFile names its own file, and keeps the quote", () => {
    const content = reply(
      object("0-weu-d1-quoted", "quoted.pdf", "File.1"),
      object("0-weu-d1-own", "own.pdf", "File.1"),
    );
    const [shown] = processMessages([typed("RichText/Media_GenericFile", content)], OWNER_ID);
    expect(shown.content).toContain("own.pdf");
    expect(shown.content).not.toContain("quoted.pdf");
    expect(shown.quote?.text).toBe("\u{1F4CE} quoted.pdf");
    expect(getMessagePreview(typed("RichText/Media_GenericFile", content), OWNER_ID)).toContain("own.pdf");
  });

  it("leaves these messages as they were when they quote nothing", () => {
    const [shown] = processMessages(
      [typed("RichText/UriObject", object("0-weu-d1-own", "own.png"))],
      OWNER_ID,
      false,
      media,
    );
    expect(shown.mediaUrl).toBe("0-weu-d1-own");
    expect(shown.quote).toBeUndefined();
  });
});

describe("a translated reply", () => {
  it("from someone else keeps its quote out of the translated text", () => {
    const translation: Message = {
      ...message("300", OTHER_ID, ""),
      messagetype: "Translation",
      content: JSON.stringify({
        translations: [{ translation: reply("Quoted words", "The translated answer"), loc: "en" }],
        oloc: "el",
        oid: "301",
      }),
    };
    const original = message("301", OTHER_ID, reply("Quoted words", "The original answer"));
    const shown = processMessages([translation, original], OWNER_ID);
    expect(shown).toHaveLength(1);
    expect(shown[0].content).toBe("The translated answer");
    expect(shown[0].quote?.text).toBe("Quoted words");
  });

  it("from the owner keeps its quote out of the original text", () => {
    const translation: Message = { ...message("300", OWNER_ID, "{}"), messagetype: "Translation" };
    const original = message("301", OWNER_ID, reply("Quoted words", "My answer"));
    const shown = processMessages([translation, original], OWNER_ID);
    expect(shown).toHaveLength(1);
    expect(shown[0].content).toBe("My answer");
    expect(shown[0].quote?.text).toBe("Quoted words");
  });
});

describe("where a quote points, in a group", () => {
  const GROUP_ID = "19:synthetic.group_01@thread.skype";
  const inGroup = (m: Message): Message => ({ ...m, conversationid: GROUP_ID });
  const original = inGroup(message("100", OWNER_ID, "Quoted words", QUOTED_AT));
  const target = (conversation: string) =>
    processMessages(
      [
        inGroup(
          message(
            "200",
            OTHER_ID,
            `<quote authorname="Synthetic Owner" messageid="100" timestamp="${seconds(QUOTED_AT)}" conversation="${conversation}">Quoted words</quote>The answer`,
          ),
        ),
        original,
      ],
      OWNER_ID,
    )[0].quote?.messageId;

  it("is the local message only when the quote names the group itself", () => {
    expect(target(GROUP_ID)).toBe("100");
    // The owner's ID names a private chat with the owner, not this group, whatever the
    // ID and the time of the quoted message
    expect(target(OWNER_ID)).toBeUndefined();
    expect(target(OTHER_ID)).toBeUndefined();
  });
});

describe("a long quote while searching", () => {
  const long = Array.from({ length: 12 }, (_, i) => `Synthetic line ${i + 1}`).join("\n") + "\nthe needle";

  async function quoteWith(searchQuery: string) {
    const [shown] = processMessages([message("200", OTHER_ID, reply(long, "The answer"))], OWNER_ID);
    renderInApp(<MessageBubble message={shown} showSender showTimestamp searchQuery={searchQuery} />);
    await waitFor(() => document.querySelector("[data-quote-text]") !== null, "the quote");
    return document.querySelector<HTMLElement>("[data-quote-text]")!;
  }
  const isClamped = (element: HTMLElement) =>
    element.hasAttribute("data-line-clamp") || /line-clamp/.test(element.getAttribute("style") ?? "");

  it("is cut to a few lines when nothing in it is searched for", async () => {
    expect(isClamped(await quoteWith(""))).toBe(true);
    unmountApp();
    // A search that matches the reply, not the quote, leaves the quote cut
    expect(isClamped(await quoteWith("answer"))).toBe(true);
  });

  it("is shown whole when the search matches in it, so the match can be seen", async () => {
    const quote = await quoteWith("needle");
    expect(isClamped(quote)).toBe(false);
    expect(quote.hasAttribute("data-quote-expanded")).toBe(true);
    expect(quote.querySelector("mark")?.textContent).toBe("needle");
  });
});

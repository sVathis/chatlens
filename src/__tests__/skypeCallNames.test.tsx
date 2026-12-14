import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { MessageBubble } from "../components/Message/MessageBubble";
import { processForDisplay } from "../sources";
import { skypeSource } from "../sources/skype";
import { conversationNames, getMessagePreview, processMessages } from "../sources/skype/messageProcessor";
import type { Message } from "../sources/skype/types";
import { useMessageStore } from "../store/messageStore";
import { filterMessages, highlightSearchMatch } from "../utils/messageSearch";
import { sanitizeMessageHtml } from "../utils/sanitizeHtml";
import { decodeXmlEntities } from "../utils/xmlEntities";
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

  it("are never taken from a call, a notice or another event, however new", () => {
    const key = OTHER_ID.replace(/^\d+:/, "").toLowerCase();
    // Newest first: events that carry a name of their own, then the person's message
    const event = (id: string, messagetype: string, minute: number): Message => ({
      ...text(id, OTHER_ID, "Profile Name Of Other", minute),
      messagetype,
      content: messagetype === "Event/Call" ? CALL.content : "Synthetic event",
    });
    const messages = [
      event("e3", "Event/Call", 30),
      event("e2", "Notice", 20),
      event("e1", "ThreadActivity/TopicUpdate", 15),
      text("m1", OTHER_ID, "Shown Other", 0),
    ];
    expect(conversationNames(messages).get(key)).toBe("Shown Other");
    // So the call line still gets the conversation's name
    expect(callContent(messages)).toContain(">Shown Other</abbr>");
    // With no message of theirs, an event's name isn't used either
    expect(conversationNames(messages.slice(0, 3)).has(key)).toBe(false);
    // Every kind of message a person writes or sends counts
    for (const messagetype of ["Text", "RichText", "RichText/UriObject", "RichText/Media_GenericFile"]) {
      const written = [{ ...text("m1", OTHER_ID, "Shown Other", 0), messagetype }];
      expect(conversationNames(written).get(key)).toBe("Shown Other");
    }
  });
});

describe("XML entities", () => {
  it("are read once, named and numeric", () => {
    expect(decodeXmlEntities("Smith &amp; Jones")).toBe("Smith & Jones");
    expect(decodeXmlEntities("&quot;Q&quot; &lt;b&gt; &apos;a&apos;")).toBe(`"Q" <b> 'a'`);
    expect(decodeXmlEntities("Ren&#233;e &#xE9;&#x1F600;")).toBe("Renée é😀");
    // One pass only, and what isn't an entity stays
    expect(decodeXmlEntities("&amp;lt; &nbsp; &#0; &#xD800; &#x110000; A & B")).toBe(
      "&lt; &nbsp; &#0; &#xD800; &#x110000; A & B",
    );
    // Names every object has are not entities
    for (const name of ["constructor", "toString", "__proto__", "hasOwnProperty", "valueOf"]) {
      expect(decodeXmlEntities(`A &${name}; B`)).toBe(`A &${name}; B`);
    }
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

  // The call record is XML: its names are read as text before they are compared or shown
  it.each([
    ["Smith &amp; Jones", "Smith & Jones"],
    ["Sam &quot;Sammy&quot; Synthetic", 'Sam "Sammy" Synthetic'],
    ["A &lt;B&gt; C", "A <B> C"],
    ["Ren&#233;e &#xC9;xample", "Renée Éxample"],
  ])("reads %s in a call record as %s", (written, name) => {
    const shown = (messages: Message[]) => {
      const holder = document.createElement("div");
      holder.innerHTML = sanitizeMessageHtml(callContent(messages));
      return holder;
    };
    // Alone, the name is shown as it reads
    const alone = shown([call("c1", 10, [[OTHER_ID, written]])]);
    expect(alone.textContent).toBe(`Call ended • 14m 28s • ${name}`);
    expect(alone.children).toHaveLength(0);
    // The same name on the person's messages: no tooltip, as the two agree
    const agreeing = shown([call("c1", 10, [[OTHER_ID, written]]), text("m1", OTHER_ID, name, 0)]);
    expect(agreeing.querySelector("abbr")).toBeNull();
    expect(agreeing.textContent).toBe(`Call ended • 14m 28s • ${name}`);
    // Another name on their messages: the record's name, as it reads, in the tooltip
    const differing = shown([call("c1", 10, [[OTHER_ID, written]]), text("m1", OTHER_ID, "Shown Other", 0)]);
    expect(differing.querySelector("abbr")!.getAttribute("title")).toBe(`Name in the call record: ${name}`);
    // And as text in the conversation list
    expect(getMessagePreview(call("c1", 10, [[OTHER_ID, written]]), OWNER_ID)).toBe(
      `Call ended • 14m 28s • ${name}`,
    );
  });

  it("is found by the name in the call record too, and shows where", () => {
    const shown = processForDisplay(skypeSource, MESSAGES, { ownerId: OWNER_ID, swapped: false });
    const found = filterMessages(shown, "profile name of");
    expect(found.map((message) => message.type)).toEqual(["call"]);
    // The match is in the tooltip, so the name standing for it is marked
    const holder = document.createElement("div");
    holder.innerHTML = highlightSearchMatch(found[0].content, "profile name of");
    expect(holder.querySelector("abbr > mark")?.textContent).toBe("Shown Other");
    expect(holder.querySelector("abbr")!.getAttribute("title")).toBe(
      "Name in the call record: Profile Name Of Other",
    );
    // The tooltip's label is not part of the archive: it finds nothing
    expect(filterMessages(shown, "in the call record")).toEqual([]);
    expect(highlightSearchMatch(found[0].content, "call record")).toBe(found[0].content);
    // A match on the name shown is marked in the usual way, once
    holder.innerHTML = highlightSearchMatch(found[0].content, "Other");
    expect(holder.querySelectorAll("mark")).toHaveLength(1);
    expect(holder.querySelector("mark")!.textContent).toBe("Other");
    // A name with characters HTML escapes is found as it reads
    const escaped = processForDisplay(
      skypeSource,
      [call("c1", 10, [[OTHER_ID, "Smith &amp; Jones"]]), text("m1", OTHER_ID, "Shown Other", 0)],
      { ownerId: OWNER_ID, swapped: false },
    );
    expect(filterMessages(escaped, "smith & jones")).toHaveLength(1);
    holder.innerHTML = highlightSearchMatch(escaped[0].content, "smith & jones");
    expect(holder.querySelector("abbr > mark")?.textContent).toBe("Shown Other");
  });

  it("is highlighted as it reads, without touching how it is written", () => {
    const shownText = (html: string) => {
      const holder = document.createElement("div");
      holder.innerHTML = html;
      return holder;
    };
    const content = callContent([call("c1", 10, [[OTHER_ID, "Smith &amp; Jones &lt;amp&gt;"]])]);
    const plain = shownText(content).textContent;
    expect(plain).toBe("Call ended • 14m 28s • Smith & Jones <amp>");
    // Whatever is searched for, the line reads the same, and the marks are the matches
    for (const [query, marks] of [
      ["&", ["&"]],
      ["amp", ["amp"]],
      ["lt", []],
      ["<", ["<"]],
      ["& jones <", ["& Jones <"]],
      ["quot", []],
      ["s", ["s", "S", "s"]],
    ] as const) {
      const holder = shownText(highlightSearchMatch(content, query));
      expect(holder.textContent).toBe(plain);
      expect([...holder.querySelectorAll("mark")].map((mark) => mark.textContent)).toEqual(marks);
    }
    // Tags and attributes are never matched: only the text between them
    const tagged = '<a href="https://example.test/span" title="span">a span</a> <strong>span</strong>';
    const holder = shownText(highlightSearchMatch(tagged, "span"));
    expect(holder.querySelector("a")!.getAttribute("href")).toBe("https://example.test/span");
    expect(holder.querySelector("a")!.getAttribute("title")).toBe("span");
    expect(holder.querySelectorAll("mark")).toHaveLength(2);
    expect(highlightSearchMatch(tagged, "strong")).toBe(tagged);
    expect(highlightSearchMatch(tagged, "href")).toBe(tagged);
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

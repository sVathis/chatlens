import { describe, expect, it } from "vitest";
import { processForDisplay } from "../sources";
import { viberSource } from "../sources/viber";
import { parseViberText, plainViberText, textToHtml } from "../sources/viber/text";
import type { ViberExport, ViberMessage } from "../sources/viber/types";
import { filterMessages, highlightSearchMatch } from "../utils/messageSearch";
import { sanitizeMessageHtml } from "../utils/sanitizeHtml";

// Synthetic text only
describe("Viber's text formatting", () => {
  it("shows bold, italic, strikethrough and monospace", () => {
    expect(textToHtml("a *bold* word")).toBe("a <strong>bold</strong> word");
    expect(textToHtml("an _italic_ word")).toBe("an <em>italic</em> word");
    expect(textToHtml("a ~struck~ word")).toBe("a <s>struck</s> word");
    expect(textToHtml("a ```fixed``` word")).toBe("a <code>fixed</code> word");
    expect(textToHtml("*a whole sentence in bold*")).toBe("<strong>a whole sentence in bold</strong>");
  });

  it("shows a doubled marker like a single one", () => {
    expect(textToHtml("it **must rain** today")).toBe("it <strong>must rain</strong> today");
    expect(textToHtml("__slanted__ and ~~gone~~")).toBe("<em>slanted</em> and <s>gone</s>");
    // A doubled marker closes only a doubled one
    expect(textToHtml("**not closed*")).toBe("**not closed*");
    expect(textToHtml("***three***")).toBe("***three***");
  });

  it("formats beside punctuation and quote marks", () => {
    expect(textToHtml("she said «_for the picnic_» and left")).toBe(
      "she said «<em>for the picnic</em>» and left",
    );
    expect(textToHtml("(«*See you at the lake!*»)")).toBe(
      "(«<strong>See you at the lake!</strong>»)",
    );
    expect(textToHtml("*really*, *truly*.")).toBe("<strong>really</strong>, <strong>truly</strong>.");
    expect(textToHtml('"*quoted*"')).toBe("&quot;<strong>quoted</strong>&quot;");
  });

  it("works in Greek and other scripts", () => {
    expect(textToHtml("Ο καιρός είναι **πολύ** _ωραίος_ σήμερα.")).toBe(
      "Ο καιρός είναι <strong>πολύ</strong> <em>ωραίος</em> σήμερα.",
    );
    expect(textToHtml("Это *очень* важно")).toBe("Это <strong>очень</strong> важно");
    // A Greek letter right after the marker makes it part of a word
    expect(textToHtml("*λέξη*άλλη")).toBe("*λέξη*άλλη");
  });

  it("leaves markers that don't pair, sit inside words or don't touch the text", () => {
    for (const text of [
      "2*3 = 6",
      "2*3*4 = 24",
      "snake_case_name",
      "a * b * c",
      "* not bold*",
      "*not bold *",
      "*Viber*bots",
      "one *star only",
      "an_ and _another",
      "~ ~",
      "**",
      "*",
      "``` ```x",
    ]) {
      expect(textToHtml(text), text).toBe(text);
    }
  });

  it("closes at the first marker placed to close", () => {
    expect(textToHtml("*a * b*")).toBe("<strong>a * b</strong>");
    expect(textToHtml("_first_part_")).toBe("<em>first_part</em>");
    expect(textToHtml("*one* and *two*")).toBe("<strong>one</strong> and <strong>two</strong>");
  });

  it("combines styles", () => {
    expect(textToHtml("*_both_*")).toBe("<strong><em>both</em></strong>");
    expect(textToHtml("*bold with _italic_ inside*")).toBe("<strong>bold with <em>italic</em> inside</strong>");
    expect(textToHtml("~*struck bold*~")).toBe("<s><strong>struck bold</strong></s>");
  });

  it("keeps bold, italic and strikethrough on one line; monospace may span lines", () => {
    expect(textToHtml("*first\nsecond*")).toBe("*first<br>second*");
    expect(textToHtml("*first*\n*second*")).toBe("<strong>first</strong><br><strong>second</strong>");
    expect(textToHtml("```line one\nline *two*```")).toBe("<code>line one<br>line *two*</code>");
  });

  it("escapes the text and adds only its own tags", () => {
    expect(textToHtml("*<b>&</b>*")).toBe("<strong>&lt;b&gt;&amp;&lt;/b&gt;</strong>");
    expect(textToHtml("```<script>x</script>```")).toBe("<code>&lt;script&gt;x&lt;/script&gt;</code>");
  });

  it("keeps links working, with markers in an address left as part of it", () => {
    const link = (url: string) => `<a href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`;
    expect(textToHtml("see https://example.com/a_b_c/x*y")).toBe(`see ${link("https://example.com/a_b_c/x*y")}`);
    expect(textToHtml("*https://example.com/page*")).toBe(`<strong>${link("https://example.com/page")}</strong>`);
    expect(textToHtml("_https://example.com/page_")).toBe(`<em>${link("https://example.com/page")}</em>`);
    expect(textToHtml("*see https://example.com/a_b now*")).toBe(
      `<strong>see ${link("https://example.com/a_b")} now</strong>`,
    );
    // A marker at the end of an address stays in it when nothing opened that formatting
    expect(textToHtml("https://example.com/x_")).toBe(link("https://example.com/x_"));
    expect(textToHtml("see http://host/~ and https://example.com/q=a*")).toBe(
      `see ${link("http://host/~")} and ${link("https://example.com/q=a*")}`,
    );
    expect(textToHtml("_a_ then https://example.com/b_")).toBe(
      `<em>a</em> then ${link("https://example.com/b_")}`,
    );
    // ...and closes formatting opened before the address, wherever that opened
    expect(textToHtml("_see https://example.com/page_")).toBe(`<em>see ${link("https://example.com/page")}</em>`);
    expect(textToHtml("_go to https://example.com/a_ b")).toBe(`<em>go to ${link("https://example.com/a")}</em> b`);
    expect(textToHtml("~old: https://example.com/x~.")).toBe(`<s>old: ${link("https://example.com/x")}</s>.`);
    expect(textToHtml("*_https://example.com/x_*")).toBe(`<strong><em>${link("https://example.com/x")}</em></strong>`);
    // A "```" that never closes is text, so it doesn't keep the marker in the address
    expect(textToHtml("Use ``` for code.\n_see https://example.com/page_")).toBe(
      `Use \`\`\` for code.<br><em>see ${link("https://example.com/page")}</em>`,
    );
    expect(textToHtml("```x *see https://example.com/a*")).toBe(
      `\`\`\`x <strong>see ${link("https://example.com/a")}</strong>`,
    );
    // ...while monospace that closes after the address holds it as typed
    expect(textToHtml("```x _https://example.com/a_ y```")).toBe("<code>x _https://example.com/a_ y</code>");
    // Formatting opened on an earlier line is over, so the marker is the address's
    expect(textToHtml("_open\nhttps://example.com/x_")).toBe(`_open<br>${link("https://example.com/x_")}`);
    // A marker in an address never closes formatting opened before it
    expect(textToHtml("*see https://example.com/a*b now*")).toBe(
      `<strong>see ${link("https://example.com/a*b")} now</strong>`,
    );
  });

  it("doesn't let a marker inside monospace close formatting around it", () => {
    expect(textToHtml("*see ```x* y``` now*")).toBe("<strong>see <code>x* y</code> now</strong>");
    expect(textToHtml("_a ```b_``` c ```d_``` e_")).toBe("<em>a <code>b_</code> c <code>d_</code> e</em>");
    // With no closer after the monospace, nothing is formatted
    expect(textToHtml("*see ```x* y```")).toBe("*see <code>x* y</code>");
    // A monospace marker that doesn't pair leaves the closer as it was
    expect(textToHtml("*see ``` x*")).toBe("<strong>see ``` x</strong>");
  });

  it("is cut into spans, and read as plain text without the markers", () => {
    expect(parseViberText("a *b _c_* d")).toEqual([
      { kind: "text", text: "a " },
      { kind: "bold", children: [{ kind: "text", text: "b " }, { kind: "italic", children: [{ kind: "text", text: "c" }] }] },
      { kind: "text", text: " d" },
    ]);
    expect(plainViberText("it **must rain**, «_for the picnic_»")).toBe("it must rain, «for the picnic»");
    expect(plainViberText("2*3 and snake_case stay")).toBe("2*3 and snake_case stay");
    expect(plainViberText("```code``` at https://example.com/a_b")).toBe("code at https://example.com/a_b");
  });

  it("stays quick on text full of markers that never close", () => {
    const text = "*a _b ~c ".repeat(20_000);
    const started = performance.now();
    expect(textToHtml(text)).toBe(text);
    expect(performance.now() - started).toBeLessThan(2000);
  });

  it("survives the sanitizer that guards what is shown", () => {
    const html = textToHtml("*b* _i_ ~s~ ```m``` https://example.com");
    expect(sanitizeMessageHtml(html)).toBe(html);
  });
});

const START = Date.UTC(2026, 7, 9, 9, 0, 0);
const MINUTE = 60_000;
const alice = (id: number, at: number, text: string, extra: Partial<ViberMessage> = {}): ViberMessage => ({
  id,
  timestamp: START + at,
  authorId: 2,
  outgoing: false,
  kind: "text",
  text,
  ...extra,
});

function show(messages: ViberMessage[]) {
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
  const chat = viberSource.fromJson(data);
  const conversation = chat.conversations[0];
  const shown = processForDisplay(viberSource, conversation.messages, { ownerId: chat.ownerId, swapped: false });
  return { chat, conversation, shown };
}

describe("formatted Viber messages in the viewer", () => {
  const LONG = "A synthetic message that is long enough to be told apart, about *nothing* at all.";
  const EARLIER = "A synthetic message that is long enough to be told apart, about **nothing much** at all.";
  const { chat, conversation, shown } = show([
    alice(103, 3 * MINUTE, "Fine, *see you* then"),
    alice(102, 2 * MINUTE, "Agreed", { replyTo: { text: "It **must rain**, «_only if it rains_»", messageId: 101 } }),
    alice(101, MINUTE, "It **must rain**, «_only if it rains_»"),
    alice(100, 0, LONG),
    alice(99, 0.5 * MINUTE, EARLIER, { edited: true }),
    alice(98, 0.8 * MINUTE, LONG, { edited: true }),
  ]);
  const byId = (id: string) => shown.find((m) => m.id === id)!;

  it("shows the formatting in the message", () => {
    expect(byId("101").content).toBe("It <strong>must rain</strong>, «<em>only if it rains</em>»");
  });

  it("quotes, lists earlier wordings and previews without the markers", () => {
    expect(byId("102").quote?.text).toBe("It must rain, «only if it rains»");
    expect(byId("100").edits?.map((edit) => edit.text)).toEqual([
      "A synthetic message that is long enough to be told apart, about nothing much at all.",
      "A synthetic message that is long enough to be told apart, about nothing at all.",
    ]);
    expect(viberSource.preview(conversation.messages, chat.ownerId)).toBe("Fine, see you then");
  });

  it("previews a link whose text the export wrote as null by its title", () => {
    const linked = show([
      alice(200, 0, null as unknown as string, {
        kind: "link",
        link: { url: "https://example.com/page", title: "A synthetic page" },
      }),
    ]);
    expect(viberSource.preview(linked.conversation.messages, linked.chat.ownerId)).toBe("A synthetic page");
  });

  it("is found by its words, not by its markers, and highlighted inside the formatting", () => {
    expect(filterMessages(shown, "must rain").map((m) => m.id).sort()).toEqual(["101", "102"]);
    expect(filterMessages(shown, "nothing much").map((m) => m.id)).toEqual(["100"]);
    expect(filterMessages(shown, "**")).toEqual([]);
    expect(filterMessages(shown, "_only")).toEqual([]);
    expect(highlightSearchMatch(byId("101").content, "must")).toBe(
      'It <strong><mark style="background-color: rgba(255, 255, 0, 0.4); padding: 2px 0;">must</mark> rain</strong>, «<em>only if it rains</em>»',
    );
  });
});

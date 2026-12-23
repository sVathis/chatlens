import { expect, test, type Page } from "@playwright/test";
import { crc32, deflateSync } from "node:zlib";
import { CHATLENS_E2E_BASE_URL } from "../playwright.config";
import type { ViberExport, ViberMessage } from "../src/sources/viber/types";
import { linkedMessage, overlaps, uploadInput } from "./helpers";

// A synthetic Viber export: one chat laid out like a typical exchange. No real content.
const at = (h: number, m: number) => new Date(2023, 4, 24, h, m).getTime();
let nextId = 1;
const text = (from: "me" | "alice", time: number, body: string, extra: Partial<ViberMessage> = {}) => ({
  id: nextId++,
  timestamp: time,
  authorId: from === "me" ? 1 : 2,
  outgoing: from === "me",
  kind: "text",
  text: body,
  ...extra,
});
// Three lines by its own line breaks, each too short to wrap in any font, so the height
// of the quote panel that shows it doesn't depend on how the machine renders text
const THREE_LINES = "A synthetic first line.\nA synthetic second line.\nA synthetic third line.";
const messages: ViberMessage[] = [
  text("me", at(14, 32), "A synthetic message of mine that runs over two lines, so the bubble's width and its lines can be compared with Viber's.", { edited: true }),
  text("alice", at(14, 37), "Short synthetic reply."),
  text("alice", at(14, 37), "Another synthetic line."),
  text("alice", at(14, 37), THREE_LINES),
];
messages.push(
  text("me", at(14, 38), "Answering the short one.", {
    replyTo: { text: "Short synthetic reply.", messageId: messages[1].id },
  }),
  text("me", at(14, 38), "A synthetic answer to the long message, itself long enough to take up two lines under the quote panel.", {
    replyTo: { text: THREE_LINES, messageId: messages[3].id },
  }),
  text("alice", at(14, 39), "One more synthetic message from Alice."),
  { id: nextId++, timestamp: at(20, 37), peerId: 2, kind: "call" },
);
const data: ViberExport = {
  format: "viberpc-export",
  version: 1,
  exportedAt: "2024-01-01T00:00:00Z",
  self: { contactIds: [1], name: "Me Synthetic", number: "+10000000001" },
  contacts: {
    "1": { name: "Me Synthetic", number: "+10000000001" },
    "2": { name: "Alice Example", number: "+10000000002" },
  },
  chats: [{ id: 10, title: "Alice Example (+10000000002)", type: "direct", memberIds: [2], messages }],
};
const upload = {
  name: "viber_export.json",
  mimeType: "application/json",
  buffer: Buffer.from(JSON.stringify(data)),
};

/** A small striped PNG, to stand for a profile picture. */
function picture(size = 32): Buffer {
  const chunk = (type: string, body: Buffer) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(body.length);
    const typed = Buffer.concat([Buffer.from(type, "ascii"), body]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(typed));
    return Buffer.concat([length, typed, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const colours = [[157, 129, 137], [218, 203, 190], [94, 80, 63], [174, 196, 190]];
  const rows: number[] = [];
  for (let y = 0; y < size; y++) {
    rows.push(0);
    for (let x = 0; x < size; x++) rows.push(...colours[Math.floor((x + 2 * y) / 7) % colours.length]);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.from(rows))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

test("shows a Viber chat like Viber for desktop, with a picture chosen for the contact", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1400, height: 820 });
  await page.goto(CHATLENS_E2E_BASE_URL);
  await uploadInput(page).setInputFiles(upload);
  await expect(page.locator("[data-viber-row]")).toHaveCount(7);

  // Header: the person's initials (no picture yet), name and number
  const header = page.locator("[data-message-header]");
  await expect(header.locator("[data-header-title]")).toHaveText("Alice Example");
  await expect(header.locator("[data-header-subtitle]")).toHaveText("+10000000002");
  await expect(header).toHaveCSS("background-color", "rgb(255, 255, 255)");

  // Viber's colours: off-white page, white bubbles for Alice, light blue for mine
  const bubbles = page.locator("[data-viber-bubble]");
  await expect(bubbles.nth(0)).toHaveCSS("background-color", "rgb(224, 238, 252)");
  await expect(bubbles.nth(1)).toHaveCSS("background-color", "rgb(255, 255, 255)");
  await expect(page.locator("[data-message-scroll-container]")).toHaveCSS(
    "background-color",
    "rgb(250, 248, 249)",
  );
  // The time inside each bubble, "Edited" on the edited one, and a heart beside each
  await expect(bubbles.nth(0).locator("[data-bubble-time]")).toHaveText("Edited 24 May 2023, 2:32:00 PM");
  await expect(page.locator("[data-viber-heart]")).toHaveCount(7);
  // My reply quotes Alice, by name, in a darker blue panel, with the reply arrow
  const reply = bubbles.nth(4);
  await expect(reply.locator("[data-quote-author]")).toHaveText("Alice Example");
  await expect(reply.locator("[data-quote]")).toHaveCSS("background-color", "rgb(204, 227, 249)");
  await expect(reply.locator("[data-reply-mark]")).toBeVisible();

  // A long quote, as Viber lays it out: a panel across the bubble, 10px from its edges,
  // with a 4px dark bar, the author in bold and the text at the size of the message's
  const longReply = bubbles.nth(5);
  const panel = longReply.locator("[data-viber-quote]");
  await expect(panel).toHaveCSS("border-left-width", "4px");
  await expect(panel).toHaveCSS("border-left-color", "rgb(50, 50, 50)");
  await expect(panel.locator("[data-quote-author]")).toHaveCSS("font-weight", "600");
  await expect(panel.locator("[data-quote-text]")).toHaveCSS("font-size", "16px");
  // The author's line and the quote's three lines (its own line breaks: see THREE_LINES)
  await expect(panel.locator("[data-quote-text]")).toHaveText(THREE_LINES);
  // The panel within its bubble. Both are measured in the same instant: the list may
  // still be scrolling to its newest message, and two separate measurements would then
  // be of different moments
  const within = await longReply.evaluate((bubble) => {
    const outer = bubble.getBoundingClientRect();
    const inner = bubble.querySelector("[data-viber-quote]")!.getBoundingClientRect();
    return {
      left: Math.round(inner.left - outer.left),
      right: Math.round(outer.right - inner.right),
      top: Math.round(inner.top - outer.top),
      height: Math.round(inner.height),
    };
  });
  // 10px from the bubble's edges (plus its 1px border); the author's line and three of text
  expect(within).toEqual({ left: 11, right: 11, top: 11, height: 4 * 24 + 18 });
  // The quoted message is in the chat: clicking the quote is how to get to it
  await expect(panel).toHaveAttribute("role", "button");
  await expect(panel).toHaveAttribute("data-quote-id", String(messages[3].id));
  // The call: Viber's grey, darkened so its white text can be read, with the time alone as Viber writes it
  const call = page.locator("[data-viber-call]");
  await expect(call).toContainText("Call with Alice Example");
  await expect(call.locator("[data-call-time]")).toHaveText("8:37 PM");
  await expect(call).toHaveCSS("background-color", "rgb(117, 116, 119)");
  await page.screenshot({ path: testInfo.outputPath("viber-initials.png") });

  // On hover, the copy-link button shows in a place of its own, clear of the heart, for
  // other people's messages and mine
  for (const row of [page.locator("[data-viber-row]").nth(1), page.locator("[data-viber-row]").nth(0)]) {
    await row.hover();
    const link = row.locator(".chatlens-copy-link");
    await expect(link).toHaveCSS("opacity", "1");
    expect(await overlaps(link, row.locator("[data-viber-heart]"))).toBe(false);
    expect(await overlaps(link, row.locator("[data-viber-bubble]"))).toBe(false);
  }
  await page.mouse.move(0, 0);

  // Choose a picture through the header's avatar
  await header.getByRole("button", { name: "Picture of Alice Example" }).click();
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("menuitem", { name: "Choose picture…" }).click();
  await (await chooser).setFiles({ name: "face.png", mimeType: "image/png", buffer: picture() });
  // In the header and on her chat in the list
  await expect(page.locator("[data-contact-avatar][data-has-picture]")).toHaveCount(2);
  await expect(header.locator("[data-contact-avatar] img")).toBeVisible();
  await page.mouse.move(0, 0);
  await page.screenshot({ path: testInfo.outputPath("viber-picture.png") });

  // Still there after a reload, in the dark scheme too
  await page.emulateMedia({ colorScheme: "dark" });
  await page.reload();
  await uploadInput(page).setInputFiles(upload);
  await expect(page.locator("[data-contact-avatar][data-has-picture]")).toHaveCount(2);
  await expect(page.locator("[data-viber-bubble]").nth(0)).toHaveCSS(
    "background-color",
    "rgb(36, 71, 107)",
  );
  await page.screenshot({ path: testInfo.outputPath("viber-dark.png") });
});

for (const width of [320, 375, 768]) {
  test(`dates and times stay whole inside the bubbles in a ${width}px window`, async ({ page }, testInfo) => {
    // The direct chat (an edited message, a reply, a call) and a group, which has the
    // sender's picture beside the bubbles as well
    // In September, the longest month name
    const inSeptember = messages.map((message) => ({
      ...message,
      timestamp: new Date(new Date(message.timestamp).setMonth(8)).getTime(),
    }));
    const direct = { ...data.chats[0], messages: inSeptember };
    const group = { id: 11, title: "Synthetic Group", type: "group" as const, memberIds: [2], messages: inSeptember };
    for (const chat of [direct, group]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(CHATLENS_E2E_BASE_URL);
      await uploadInput(page).setInputFiles({
        ...upload,
        buffer: Buffer.from(JSON.stringify({ ...data, chats: [chat] })),
      });
      await expect(page.locator("[data-viber-row]")).toHaveCount(7);
      await expect(page.locator("[data-bubble-time]").first()).toHaveText("Edited 24 September 2023, 2:32:00 PM");

      const rows = await page.locator("[data-viber-row]").evaluateAll((elements) =>
        elements.map((row) => {
          const box = (selector: string) => {
            const rect = row.querySelector(selector)?.getBoundingClientRect();
            return rect ? { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom } : null;
          };
          const rowBox = row.getBoundingClientRect();
          // Each unbreakable half of the date and time
          const parts = [...row.querySelectorAll("[data-bubble-time] .date-time-part")].map((part) => {
            const rect = part.getBoundingClientRect();
            return { left: rect.left, right: rect.right };
          });
          return {
            row: { left: rowBox.left, right: rowBox.right },
            bubble: box("[data-viber-bubble]"),
            heart: box("[data-viber-heart]"),
            copy: box(".chatlens-copy-link"),
            parts,
            words: (row.querySelector("[data-viber-bubble]")?.textContent ?? "").length,
          };
        }),
      );
      for (const row of rows) {
        const bubble = row.bubble!;
        // The date and the time are inside the bubble, each in one piece
        expect(row.parts).toHaveLength(2);
        for (const part of row.parts) {
          expect(part.left).toBeGreaterThanOrEqual(bubble.left);
          expect(part.right).toBeLessThanOrEqual(bubble.right);
        }
        // The bubble, the heart and the link button are side by side, inside the row
        const beside = [bubble, row.heart!, row.copy!].sort((a, b) => a.left - b.left);
        expect(beside[0].left).toBeGreaterThanOrEqual(row.row.left - 0.5);
        expect(beside[2].right).toBeLessThanOrEqual(row.row.right + 0.5);
        expect(beside[0].right).toBeLessThanOrEqual(beside[1].left + 0.5);
        expect(beside[1].right).toBeLessThanOrEqual(beside[2].left + 0.5);
        // A long message keeps a bubble wide enough to read
        if (row.words > 100) expect(bubble.right - bubble.left).toBeGreaterThan(150);
      }
      // The call's time fits in its bubble
      const call = await page.locator("[data-viber-call]").evaluate((pill) => {
        const box = pill.getBoundingClientRect();
        const time = pill.querySelector("[data-call-time]")!;
        const rect = time.getBoundingClientRect();
        return {
          inside: rect.width > 0 && rect.left >= box.left && rect.right <= box.right,
          text: time.textContent,
        };
      });
      expect(call).toEqual({ inside: true, text: "8:37 PM" });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await page.screenshot({ path: testInfo.outputPath(`viber-${chat.type}-${width}.png`) });
    }
  });
}

test("a Viber quote takes you to the quoted message, by mouse and by keyboard", async ({ page }) => {
  // Two quoted messages far up the chat, forty messages before the replies that quote them
  const early = (id: number, minute: number, body: string): ViberMessage => ({
    id,
    timestamp: at(8, minute),
    authorId: 2,
    outgoing: false,
    kind: "text",
    text: body,
  });
  const filler: ViberMessage[] = Array.from({ length: 40 }, (_, i) => ({
    id: 2000 + i,
    timestamp: at(9, i),
    authorId: i % 2 ? 1 : 2,
    outgoing: i % 2 === 1,
    kind: "text",
    text: `Synthetic filler ${i}`,
  }));
  const replyTo = (id: number, minute: number, quoted: ViberMessage): ViberMessage => ({
    id,
    timestamp: at(18, minute),
    authorId: 1,
    outgoing: true,
    kind: "text",
    text: `Synthetic reply ${id}`,
    replyTo: { text: quoted.text, messageId: quoted.id },
  });
  const first = early(1001, 0, "The first quoted message");
  const second = early(1002, 1, "The second quoted message");
  const chat = structuredClone(data);
  chat.chats[0].messages = [first, second, ...filler, replyTo(3001, 0, first), replyTo(3002, 1, second)];

  await page.goto(CHATLENS_E2E_BASE_URL);
  await uploadInput(page).setInputFiles({ ...upload, buffer: Buffer.from(JSON.stringify(chat)) });
  const row = (id: number) => page.locator(`[data-message-id="${id}"]`);
  const quoteOf = (id: number) => row(id).locator("[data-viber-quote]");
  await expect(quoteOf(3002)).toBeVisible();
  // The chat opens at its newest messages: the quoted ones aren't even rendered
  await expect(row(1001)).toHaveCount(0);
  await expect(row(1002)).toHaveCount(0);

  // By mouse
  await quoteOf(3002).click();
  await expect(row(1002)).toBeInViewport();
  await expect(row(1002)).toContainText("The second quoted message");

  // Back at the replies, by keyboard: the quote is focusable, and Enter activates it
  await page.locator("[data-message-scroll-container]").evaluate((el) => el.scrollTo(0, el.scrollHeight));
  await expect(quoteOf(3001)).toBeVisible();
  await quoteOf(3001).focus();
  await expect(quoteOf(3001)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(row(1001)).toBeInViewport();
  await expect(row(1001)).toContainText("The first quoted message");
});

test("a call is shown as Viber shows it when the export says what it was, and never as a placeholder", async ({ page }, testInfo) => {
  // What a later ViberPC-Export may write for a call (`outgoing` and `call`), and what
  // today's writes for a message it cannot read: a system message with a placeholder text
  const chat = structuredClone(data);
  chat.chats[0].messages = [
    text("alice", at(22, 6), "A synthetic message before the calls."),
    { id: 5001, timestamp: at(22, 10), authorId: 1, outgoing: true, kind: "system", text: "[system message]" },
    { id: 5002, timestamp: at(22, 20), peerId: 2, kind: "call", outgoing: false, call: { missed: true, incoming: true } },
    {
      id: 5003,
      timestamp: at(23, 47),
      peerId: 2,
      kind: "call",
      outgoing: true,
      call: { answeredElsewhere: true, incoming: true, video: true },
    },
    // As ViberPC-Export writes calls: no side, so in the middle, as Viber shows them
    { id: 5004, timestamp: at(23, 50), peerId: 2, kind: "call", call: { missed: true, incoming: true, video: true } },
    { id: 5005, timestamp: at(23, 53), peerId: 2, kind: "call", call: { incoming: true, video: true, durationMs: 29000 } },
    { id: 5006, timestamp: at(23, 56), peerId: 2, kind: "call", call: { answeredElsewhere: true, incoming: true, video: false } },
  ];

  for (const width of [1400, 320]) {
    await page.setViewportSize({ width, height: 820 });
    await page.goto(CHATLENS_E2E_BASE_URL);
    await uploadInput(page).setInputFiles({ ...upload, buffer: Buffer.from(JSON.stringify(chat)) });
    const row = (id: number) => page.locator(`[data-message-id="${id}"]`);
    const answered = row(5003).locator("[data-viber-call]");
    await expect(answered).toContainText("Answered on another device");
    await expect(answered.locator("[data-call-time]")).toHaveText("11:47 PM");
    await expect(answered.locator("[data-call-direction]")).toHaveAttribute("data-call-direction", "incoming");
    await expect(answered.locator("[data-call-icon]")).toHaveAttribute("data-call-icon", "video");
    const missed = row(5002).locator("[data-viber-call]");
    await expect(missed).toContainText("Missed call");
    // Viber's red for a missed call and its grey for any other, darkened to be read
    await expect(missed).toHaveCSS("background-color", "rgb(198, 47, 61)");
    await expect(answered).toHaveCSS("background-color", "rgb(117, 116, 119)");
    // The badge is a darker grey, and red on a missed call
    const badge = (id: number) => row(id).locator("[data-call-icon]").locator("xpath=..");
    await expect(badge(5003)).toHaveCSS("background-color", "rgb(90, 89, 92)");
    await expect(badge(5004)).toHaveCSS("background-color", "rgb(163, 32, 47)");
    await expect(row(5004).locator("[data-viber-call]")).toHaveText(/Missed video call\s*11:50 PM/);
    // A call that was answered says how long it lasted, in brackets as in Viber
    await expect(row(5005).locator("[data-viber-call]")).toHaveText(/Incoming video call\s+\(0:29\)\s*11:53 PM/);
    await expect(row(5006).locator("[data-call-icon]")).toHaveAttribute("data-call-icon", "phone");
    await expect(missed.locator("[data-call-icon]")).toHaveAttribute("data-call-icon", "phone");
    // A call has no heart; the one message has
    await expect(page.locator("[data-viber-heart]")).toHaveCount(1);
    // The message the exporter could not read says so, in the middle
    await expect(row(5001).locator("[data-pill-text]")).toHaveText("Call or notice — details not in this export");
    // With when it happened, whole inside its pill
    await expect(row(5001).locator("[data-pill-time]")).toHaveText("24 May 2023, 10:10:00 PM");
    const pill = await row(5001).locator("[data-center-pill]").evaluate((box) => {
      const outer = box.getBoundingClientRect();
      return [...box.querySelectorAll("[data-pill-time] .date-time-part")].map((part) => {
        const rect = part.getBoundingClientRect();
        return rect.width > 0 && rect.left >= outer.left && rect.right <= outer.right;
      });
    });
    expect(pill).toEqual([true, true]);
    // Viber's words don't name the other person, who is in a tooltip, with no line under them
    await expect(answered.locator("abbr")).toHaveAttribute("title", "Call with: Alice Example");
    await expect(answered.locator("abbr")).toHaveCSS("text-decoration-line", "none");
    await expect(page.getByText("[system message]")).toHaveCount(0);

    // Mine at the right of the chat, the other person's at the left, both inside it,
    // measured in the same instant
    const sides = await page.locator("[data-message-scroll-container]").evaluate((pane) => {
      const box = pane.getBoundingClientRect();
      const of = (id: number) =>
        pane.querySelector(`[data-message-id="${id}"] [data-viber-call]`)!.getBoundingClientRect();
      const [mine, theirs] = [of(5003), of(5002)];
      const time = pane.querySelector('[data-message-id="5003"] [data-call-time]')!.getBoundingClientRect();
      return {
        mineFromRight: Math.round(box.right - mine.right),
        theirsFromLeft: Math.round(theirs.left - box.left),
        mineInside: mine.left >= box.left,
        theirsInside: theirs.right <= box.right,
        timeInside: time.left >= mine.left && time.right <= mine.right,
      };
    });
    expect(sides.mineFromRight).toBeLessThan(40);
    expect(sides.theirsFromLeft).toBeLessThan(40);
    expect(sides).toMatchObject({ mineInside: true, theirsInside: true, timeInside: true });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`viber-calls-${width}.png`) });
  }
});

// A chat too long to show at once (so there is something to "load all"), with a name
// too long for any header
const LONG_NAME = "Alexandria Synthetic-Example of the Very Long Family Name";
const longChat: ViberExport = {
  ...data,
  contacts: { ...data.contacts, "2": { name: LONG_NAME, number: "+10000000002" } },
  chats: [
    {
      id: 10,
      title: `${LONG_NAME} (+10000000002)`,
      type: "direct",
      memberIds: [2],
      messages: Array.from({ length: 600 }, (_, n) =>
        text(n % 3 === 0 ? "me" : "alice", at(9, 0) + n * 60_000, `Synthetic message number ${n}`, { id: 5000 + n }),
      ),
    },
  ],
};

/** The header's icons as they are on screen: which, where, how big and what colour. */
const headerIcons = (page: Page) =>
  page.locator("[data-message-header]").evaluate((header) => {
    const box = header.getBoundingClientRect();
    const title = header.querySelector("[data-header-title]")!.getBoundingClientRect();
    const icons = [...header.querySelectorAll<HTMLElement>("[data-viber-header-icon]")]
      .filter((icon) => icon.getBoundingClientRect().width > 0)
      .map((icon) => {
        const rect = icon.getBoundingClientRect();
        const svg = icon.querySelector("svg")!;
        return {
          name: icon.dataset.viberHeaderIcon,
          centre: Math.round(rect.left + rect.width / 2),
          middle: Math.round(rect.top + rect.height / 2),
          left: rect.left,
          right: rect.right,
          size: Math.round(svg.getBoundingClientRect().width),
          colour: getComputedStyle(svg).color,
          line: getComputedStyle(svg).strokeWidth,
        };
      });
    return { icons, left: box.left, right: box.right, height: Math.round(box.height), titleRight: title.right };
  });

test("the chat header has Viber's five icons: search, three for show, and ChatLens' functions under (i)", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1400, height: 820 });
  await page.goto(CHATLENS_E2E_BASE_URL);
  await uploadInput(page).setInputFiles({ ...upload, buffer: Buffer.from(JSON.stringify(longChat)) });
  await expect(page.locator("[data-viber-row]").first()).toBeVisible();
  const header = page.locator("[data-message-header]");
  const icon = (name: string) => header.locator(`[data-viber-header-icon="${name}"]`);

  // Viber's order, size, line and colours: dark grey, and Viber's purple for the (i)
  const wide = await headerIcons(page);
  expect(wide.icons.map((each) => each.name)).toEqual([
    "Search",
    "Add participant",
    "Voice call",
    "Video call",
    "Chat info",
  ]);
  for (const each of wide.icons) {
    expect(each.size).toBe(26);
    expect(parseFloat(each.line)).toBe(1.5);
    expect(each.middle).toBe(wide.icons[0].middle);
    expect(each.colour).toBe(each.name === "Chat info" ? "rgb(115, 96, 242)" : "rgb(74, 74, 79)");
  }
  // Evenly spaced, at the right of the header, clear of the name
  const steps = wide.icons.slice(1).map((each, i) => each.centre - wide.icons[i].centre);
  expect(new Set(steps).size).toBe(1);
  expect(steps[0]).toBe(46);
  expect(wide.icons[4].right).toBeLessThanOrEqual(wide.right);
  expect(wide.right - wide.icons[4].right).toBeLessThan(30);
  expect(wide.titleRight).toBeLessThanOrEqual(wide.icons[0].left);
  await header.screenshot({ path: testInfo.outputPath("viber-header-icons.png") });

  // The three for show: nothing happens, nothing is asked of the network, and they say so
  const requests: string[] = [];
  page.on("request", (request) => requests.push(request.url()));
  const url = page.url();
  for (const name of ["Add participant", "Voice call", "Video call"]) {
    await expect(icon(name)).toHaveAttribute("aria-disabled", "true");
    await expect(icon(name)).toHaveAttribute("title", `${name}: not available in ChatLens`);
    // Forced: Playwright won't otherwise click what says it is disabled, and a person can
    await icon(name).hover({ force: true });
    await icon(name).click({ force: true });
  }
  expect(requests).toEqual([]);
  expect(page.url()).toBe(url);
  await expect(page.getByRole("menu")).toHaveCount(0);
  // (The closed search bar is collapsed, not removed: its button says whether it is open)
  const search = page.getByRole("button", { name: "Search messages" });
  await expect(search).toHaveAttribute("aria-pressed", "false");

  // The magnifying glass is ChatLens' search: it opens it, ready to type in, and closes it
  await search.click();
  await expect(search).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByPlaceholder("Search messages...")).toBeFocused();
  await search.click();
  await expect(search).toHaveAttribute("aria-pressed", "false");

  // The (i) opens its menu under the mouse; "Load all messages" loads the chat's start
  await expect(page.locator('[data-message-id="5000"]')).toHaveCount(0);
  await icon("Chat info").hover();
  const menu = page.getByRole("menu");
  // (Faded in, so the screenshot shows it as it is read)
  await expect(menu).toHaveCSS("opacity", "1");
  await page.screenshot({ path: testInfo.outputPath("viber-header-menu.png") });
  await expect(menu.getByRole("menuitem")).toHaveText(["Load all messages", "View from other person's perspective"]);
  await menu.getByRole("menuitem", { name: "Load all messages" }).click();
  await expect(menu).toHaveCount(0);
  // Nothing more to load, so the menu no longer offers it
  await icon("Chat info").hover();
  await expect(menu.getByRole("menuitem")).toHaveText(["View from other person's perspective"]);

  // And the role swap: the header becomes the owner's, and the menu says it is on
  await menu.getByRole("menuitem", { name: "View from other person's perspective" }).click();
  await expect(header.locator("[data-header-title]")).toHaveText("Me Synthetic");
  await page.mouse.move(10, 400);
  await icon("Chat info").hover();
  const back = menu.getByRole("menuitem", { name: "Switch back to your perspective" });
  await expect(back).toHaveAttribute("data-checked", "true");
  await back.click();
  await expect(header.locator("[data-header-title]")).toHaveText(LONG_NAME);
});

for (const width of [320, 375, 768]) {
  test(`the header's icons and (i) menu fit a ${width}px window, by tap and by keyboard`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 700 });
    await page.goto(CHATLENS_E2E_BASE_URL);
    await uploadInput(page).setInputFiles({ ...upload, buffer: Buffer.from(JSON.stringify(longChat)) });
    await expect(page.locator("[data-viber-row]").first()).toBeVisible();
    const header = page.locator("[data-message-header]");

    // Search and (i) are always there; the three for show only where there is room
    const narrow = await headerIcons(page);
    const names = narrow.icons.map((each) => each.name);
    expect(names[0]).toBe("Search");
    expect(names.at(-1)).toBe("Chat info");
    expect([2, 5]).toContain(names.length);
    // The long name is cut before the icons, which stay inside the header, on one line
    expect(narrow.titleRight).toBeLessThanOrEqual(narrow.icons[0].left);
    expect(narrow.icons.at(-1)!.right).toBeLessThanOrEqual(narrow.right);
    expect(narrow.icons.every((each) => each.middle === narrow.icons[0].middle)).toBe(true);
    expect(narrow.height).toBeLessThan(90);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

    // By keyboard: Enter on the (i) opens the menu, the arrows and Enter choose from it
    const info = header.getByRole("button", { name: "Chat info" });
    const menu = page.getByRole("menu");
    await info.focus();
    await page.keyboard.press("Enter");
    await expect(menu).toBeVisible();
    // The whole menu is inside the window
    const inside = await menu.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return rect.left >= 0 && rect.right <= window.innerWidth && rect.width > 0;
    });
    expect(inside).toBe(true);
    await expect(menu).toHaveCSS("opacity", "1");
    await page.screenshot({ path: testInfo.outputPath(`viber-header-menu-${width}.png`) });
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await info.focus();
    await page.keyboard.press("Enter");
    await expect(menu).toBeVisible();
    // The menu takes the focus once it is open; the arrows then walk its items
    await expect(menu.locator(":focus")).toHaveCount(1);
    await page.keyboard.press("ArrowDown");
    await expect(menu.getByRole("menuitem").first()).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(menu.getByRole("menuitem").last()).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(header.locator("[data-header-title]")).toHaveText("Me Synthetic");

    // By touch, where nothing hovers: a tap opens it, and a tap on an item uses it
    await info.dispatchEvent("click");
    await expect(menu).toBeVisible();
    await menu.getByRole("menuitem", { name: "Switch back to your perspective" }).dispatchEvent("click");
    await expect(header.locator("[data-header-title]")).toHaveText(LONG_NAME);
  });
}

// A message as Viber sometimes keeps it: once as sent (already with its final text) and
// once more for each edit, with something else said in between
const WORDING = "A synthetic message that is long enough to be told from a short one, about nothing at all.";
const FIRST_EDIT = WORDING.replace("message", "mesage").replace("enough", "enuogh");
const SECOND_EDIT = WORDING.replace("enough", "enuogh");
const editedChat: ViberExport = {
  ...data,
  chats: [
    {
      ...data.chats[0],
      messages: [
        text("alice", at(12, 41), WORDING, { id: 9204 }),
        text("alice", at(12, 42), "Something else, said in between.", { id: 9203 }),
        text("alice", at(12, 43), FIRST_EDIT, { id: 9202, edited: true }),
        text("alice", at(12, 43) + 16_000, SECOND_EDIT, { id: 9201, edited: true }),
        text("alice", at(12, 43) + 34_000, WORDING, { id: 9200, edited: true }),
      ],
    },
  ],
};

for (const width of [1400, 320]) {
  test(`a message Viber kept once for each edit is one bubble, with its edits on "Edited" (${width}px)`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 820 });
    await page.goto(CHATLENS_E2E_BASE_URL);
    await uploadInput(page).setInputFiles({ ...upload, buffer: Buffer.from(JSON.stringify(editedChat)) });

    // Two bubbles for five records: the message, when it was sent, and what followed it
    const rows = page.locator("[data-viber-row]");
    await expect(rows).toHaveCount(2);
    const message = page.locator('[data-message-id="9204"]');
    await expect(message.locator("[data-viber-bubble]")).toContainText(WORDING);
    await expect(message.locator("[data-bubble-time]")).toHaveText("Edited 24 May 2023, 12:41:00 PM");
    await expect(page.locator('[data-message-id="9203"] [data-edited]')).toHaveCount(0);

    // "Edited" opens the edits, by keyboard too: each with its time, oldest first
    const edited = message.getByRole("button", { name: "Edited" });
    await edited.focus();
    await page.keyboard.press("Enter");
    const history = page.locator("[data-edit-history]");
    await expect(history).toBeVisible();
    await expect(history).toHaveCSS("opacity", "1");
    await expect(history.locator("[data-edit-version]")).toHaveText([
      `24 May 2023, 12:43:00 PM${FIRST_EDIT}`,
      `24 May 2023, 12:43:16 PM${SECOND_EDIT}`,
      `24 May 2023, 12:43:34 PM (as shown)${WORDING}`,
    ]);
    const inside = await history.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return rect.left >= 0 && rect.right <= window.innerWidth && rect.top >= 0 && rect.bottom <= window.innerHeight;
    });
    expect(inside).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`viber-edits-${width}.png`) });
    await page.keyboard.press("Escape");
    await expect(history).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

    // A link to one of the edit records (a report may hold one) opens the message
    await page.evaluate(() => {
      window.location.hash = "conversationId=viber%3A10&messageId=9201";
    });
    await expect(linkedMessage(page, "9204")).toBeVisible();

    // A word that only an earlier wording has still finds it
    await page.getByRole("button", { name: "Search messages" }).click();
    await page.getByPlaceholder("Search messages...").fill("enuogh");
    await expect(page.locator("[data-message-id]")).toHaveCount(1);
    await expect(page.locator('[data-message-id="9204"]')).toBeVisible();
  });
}

import { expect, test } from "@playwright/test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { CHATLENS_E2E_BASE_URL } from "../playwright.config";
import { overlaps, uploadFolder, uploadInput } from "./helpers";

// A synthetic Skype export: one chat, laid out like a typical exchange. No real content.
const OWNER = "8:live:.cid.synthetic-owner";
const OTHER = "8:live:.cid.synthetic-other";
const at = (h: number, m: number) => new Date(2023, 4, 24, h, m).toISOString();
const message = (id: string, from: string, name: string, time: string, content: string) => ({
  id,
  displayName: name,
  originalarrivaltime: time,
  messagetype: "RichText",
  version: 1,
  content,
  conversationid: OTHER,
  from,
  properties: null,
  amsreferences: null,
});
const exportJson = JSON.stringify({
  userId: OWNER,
  exportDate: "2024-01-01T00:00:00Z",
  conversations: [
    {
      id: OTHER,
      displayName: "Synthetic Other",
      version: 1,
      properties: {
        conversationblocked: false,
        lastimreceivedtime: null,
        consumptionhorizon: null,
        conversationstatus: null,
      },
      threadProperties: null,
      MessageList: [
        message("4", OTHER, "Synthetic Other", at(13, 12), "Second message of the run."),
        message(
          "3",
          OTHER,
          "Synthetic Other",
          at(13, 12),
          "A longer synthetic message that wraps over several lines, to compare the width of the bubble and the height of its lines with Skype's. More synthetic words to fill the lines.",
        ),
        message("2", OWNER, "Synthetic Owner", at(12, 57), "Yes, I was told too. Thanks for letting me know."),
        message("1", OTHER, "Synthetic Other", at(12, 48), "The meeting moved to 10.30"),
      ],
    },
  ],
});
const upload = { name: "messages.json", mimeType: "application/json", buffer: Buffer.from(exportJson) };

/** A small striped PNG, to stand for a profile picture. */
function picture(size = 32): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 2, 0, 0, 0], 8); // 8-bit RGB
  const colours = [[230, 57, 70], [69, 123, 157], [42, 157, 143], [244, 162, 97]];
  const rows: number[] = [];
  for (let y = 0; y < size; y++) {
    rows.push(0);
    for (let x = 0; x < size; x++) rows.push(...colours[Math.floor((x + y) / 6) % colours.length]);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.from(rows))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
const PICTURE = picture();

test("shows a Skype chat like Skype, with a picture chosen for the contact", async ({ page }, testInfo) => {
  await page.goto(CHATLENS_E2E_BASE_URL);
  await uploadInput(page).setInputFiles(upload);
  const rows = page.locator("[data-skype-row]");
  await expect(rows).toHaveCount(4);

  await expect(page.locator("[data-date-row]")).toHaveText("Wednesday, 24 May, 2023");
  await expect(page.locator("[data-skype-meta]")).toHaveText([
    "Synthetic Other, 24 May 2023, 12:48:00 PM",
    "24 May 2023, 12:57:00 PM",
    "Synthetic Other, 24 May 2023, 1:12:00 PM",
  ]);
  // Two runs of the other person's messages, each with one picture
  await expect(page.locator("[data-skype-row] [data-contact-avatar]")).toHaveCount(2);
  // A short message stays on one line
  const short = page.locator("[data-skype-bubble]").first();
  expect((await short.boundingBox())!.height).toBeLessThan(50);
  await expect(page.locator("[data-skype-bubble]").first()).toHaveCSS(
    "background-color",
    "rgb(241, 241, 241)",
  );
  await expect(page.locator("[data-skype-bubble]").nth(1)).toHaveCSS(
    "background-color",
    "rgb(212, 248, 255)",
  );
  await page.screenshot({ path: testInfo.outputPath("skype-initials.png") });

  // Choose a picture through the avatar's menu
  await page.getByRole("button", { name: "Picture of Synthetic Other" }).first().click();
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("menuitem", { name: "Choose picture…" }).click();
  await (await chooser).setFiles({ name: "face.png", mimeType: "image/png", buffer: PICTURE });
  // In both runs and in the conversation list
  await expect(page.locator("[data-contact-avatar][data-has-picture]")).toHaveCount(3);
  await expect(page.locator("[data-skype-row] [data-contact-avatar] img").first()).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("skype-picture.png") });

  // Kept in this browser: still there after a reload
  await page.reload();
  await uploadInput(page).setInputFiles(upload);
  await expect(page.locator("[data-contact-avatar][data-has-picture]")).toHaveCount(3);

  // And removed through the same menu
  await page.getByRole("button", { name: "Picture of Synthetic Other" }).first().click();
  await page.getByRole("menuitem", { name: "Remove picture" }).click();
  await expect(page.locator("[data-contact-avatar][data-has-picture]")).toHaveCount(0);

  await page.emulateMedia({ colorScheme: "dark" });
  await page.reload();
  await uploadInput(page).setInputFiles(upload);
  await expect(rows).toHaveCount(4);
  await page.screenshot({ path: testInfo.outputPath("skype-dark.png") });
});

test("keeps every message's time and readable media text in the Skype look", async ({ page }, testInfo) => {
  // After the grouped run, the owner and then the other person each send two files: one
  // the export holds, one it doesn't
  const data = JSON.parse(exportJson);
  const file = (id: string, owner: boolean, mediaId: string, name: string, minute: number) => ({
    ...message(id, owner ? OWNER : OTHER, owner ? "Synthetic Owner" : "Synthetic Other", at(13, minute), ""),
    messagetype: "RichText/UriObject",
    content: `<URIObject type="File.1" uri="https://api.asm.skype.com/v1/objects/${mediaId}"><OriginalName v="${name}"></OriginalName></URIObject>`,
  });
  data.conversations[0].MessageList.unshift(
    file("8", false, "0-weu-d1-syntheticmissing", "synthetic-missing.pdf", 30),
    file("7", false, "0-weu-d1-syntheticnotes", "synthetic-notes.pdf", 30),
    file("6", true, "0-weu-d1-syntheticmissing", "synthetic-missing.pdf", 20),
    file("5", true, "0-weu-d1-syntheticnotes", "synthetic-notes.pdf", 20),
  );
  const folder = testInfo.outputPath("export");
  await mkdir(join(folder, "media"), { recursive: true });
  await writeFile(join(folder, "messages.json"), JSON.stringify(data));
  const metadata = (filename: string) =>
    JSON.stringify({ expiry_date: "2099-01-01T00:00:00Z", filename, contents: {} });
  await writeFile(join(folder, "media", "0-weu-d1-syntheticnotes.json"), metadata("synthetic-notes.pdf"));
  await writeFile(join(folder, "media", "0-weu-d1-syntheticnotes.1.pdf"), "%PDF-1.4\n%%EOF\n");

  await page.goto(CHATLENS_E2E_BASE_URL);
  await uploadFolder(page, folder);
  await expect(page.locator("[data-skype-row]")).toHaveCount(8);

  // File links and missing-file notes are readable on both bubbles, in both schemes:
  // dark on the owner's light cyan (not white), and dark grey and dark blue on the other
  // person's grey (not Mantine's dimmed grey and light blue, under 3:1 there)
  const fileColours = async (scheme: "light" | "dark") => {
    const colours =
      scheme === "light"
        ? { own: "rgb(27, 27, 27)", otherText: "rgb(77, 80, 84)", otherLink: "rgb(0, 103, 163)" }
        : { own: "rgb(241, 241, 241)", otherText: "rgb(194, 197, 202)", otherLink: "rgb(92, 200, 247)" };
    const link = (id: string) => page.locator(`[data-message-id="${id}"] a[download]`);
    const missing = (id: string) => page.locator(`[data-message-id="${id}"] [data-media-missing]`);
    await expect(link("5")).toHaveText(/synthetic-notes\.pdf/);
    await expect(link("5")).toHaveCSS("color", colours.own);
    await expect(missing("6")).toHaveCSS("color", colours.own);
    await expect(link("7")).toHaveText(/synthetic-notes\.pdf/);
    await expect(link("7")).toHaveCSS("color", colours.otherLink);
    await expect(missing("8")).toHaveCSS("color", colours.otherText);
  };
  await fileColours("light");

  // The second message of a run has no header: its time shows beside it on hover,
  // and every bubble has its full date and time, to the second, on hover
  const second = page.locator("[data-skype-row]").nth(3);
  const time = second.locator("[data-skype-time]");
  // Always shown, with its date: a screenshot of any message says when it was sent
  await expect(time).toHaveText("24 May 2023, 1:12:00 PM");
  await expect(time).toBeVisible();
  await expect(time).toHaveCSS("opacity", "1");
  await second.hover();
  // The copy-link button shows too, clear of the smiley and the time
  const link = second.locator(".chatlens-copy-link");
  await expect(link).toHaveCSS("opacity", "1");
  expect(await overlaps(link, second.locator("[data-skype-smiley]"))).toBe(false);
  expect(await overlaps(link, time)).toBe(false);
  expect(await overlaps(link, second.locator("[data-skype-bubble]"))).toBe(false);
  await expect(second.locator("[data-skype-full-time]")).toHaveAttribute(
    "title",
    /^Wednesday,? 24 May 2023,? (at )?1:12:00\s?pm$/i,
  );

  // A file that claims to be an image but isn't one is refused
  const dialog = page.waitForEvent("dialog");
  await page.getByRole("button", { name: "Picture of Synthetic Other" }).first().click();
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("menuitem", { name: "Choose picture…" }).click();
  await (await chooser).setFiles({
    name: "broken.png",
    mimeType: "image/png",
    buffer: Buffer.from("not really a picture"),
  });
  const shown = await dialog;
  expect(shown.message()).toContain("Choose an image file");
  await shown.dismiss();
  await expect(page.locator("[data-contact-avatar][data-has-picture]")).toHaveCount(0);

  await page.emulateMedia({ colorScheme: "dark" });
  await page.reload();
  await uploadFolder(page, folder);
  await fileColours("dark");
});

test("shows a Skype reply with its quote on top, and jumps to the quoted message", async ({ page }, testInfo) => {
  const seconds = (h: number, m: number) => Math.floor(new Date(at(h, m)).getTime() / 1000);
  // A reply as Skype writes it: the quote (with the parts for old clients), then the text
  const reply = (quotedId: string, who: string, h: number, m: number, quoted: string, text: string) =>
    `<quote author="live:x" authorname="${who}" timestamp="${seconds(h, m)}" conversation="${OTHER}" messageid="${quotedId}" cuid="1">` +
    `<legacyquote>[${seconds(h, m)}] ${who}: </legacyquote>${quoted}<legacyquote>\n\n&lt;&lt;&lt; </legacyquote></quote>${text}`;
  const filler = Array.from({ length: 40 }, (_, i) =>
    message(`f${i}`, i % 2 ? OWNER : OTHER, i % 2 ? "Synthetic Owner" : "Synthetic Other", at(9, i), `Synthetic filler ${i}`),
  ).reverse();
  const data = JSON.parse(exportJson);
  data.conversations[0].MessageList = [
    message("r2", OTHER, "Synthetic Other", at(19, 11), reply("q2", "Synthetic Owner", 18, 37, "(a short synthetic aside)", "A synthetic answer to the aside, long enough to wrap onto a second line of the bubble.")),
    message("r1", OWNER, "Synthetic Owner", at(18, 51), reply("q1", "Synthetic Owner", 8, 0, "A synthetic earlier message of mine, quoted here in italics, long enough to wrap onto a second line.", "The synthetic reply under the quote, which also runs over more than one line so the rule above it has something to sit on.")),
    message("q2", OWNER, "Synthetic Owner", at(18, 37), "(a short synthetic aside)"),
    ...filler,
    message("q1", OWNER, "Synthetic Owner", at(8, 0), "A synthetic earlier message of mine, quoted here in italics, long enough to wrap onto a second line."),
  ];
  await page.setViewportSize({ width: 1000, height: 760 });
  await page.goto(CHATLENS_E2E_BASE_URL);
  await uploadInput(page).setInputFiles({ ...upload, buffer: Buffer.from(JSON.stringify(data)) });

  const mine = page.locator('[data-message-id="r1"]');
  const quote = mine.locator("[data-skype-quote]");
  await expect(quote.locator("[data-quote-text]")).toHaveText(/^A synthetic earlier message of mine/);
  await expect(quote.locator("[data-quote-text]")).toHaveCSS("font-style", "italic");
  // The same day as the reply: the time alone
  await expect(quote.locator("[data-quote-meta]")).toHaveText("Synthetic Owner, 24 May 2023, 8:00:00 AM");
  // Only the reply is the message's text: none of the parts for old clients
  await expect(mine.locator("[data-skype-bubble]")).not.toContainText("<<<");
  await expect(mine.locator("[data-skype-bubble]")).not.toContainText(`[${seconds(8, 0)}]`);
  // The quote is above the reply, with a rule under it
  // (Measured together, in case the list is still scrolling)
  const spaceUnderQuote = await mine.locator("[data-skype-bubble]").evaluate((bubble) => {
    const inner = bubble.querySelector("[data-skype-quote]")!.getBoundingClientRect();
    return bubble.getBoundingClientRect().bottom - inner.bottom;
  });
  expect(spaceUnderQuote).toBeGreaterThan(20);
  await expect(quote).toHaveCSS("border-bottom-style", "solid");
  await expect(page.locator('[data-message-id="r2"] [data-quote-meta]')).toHaveText(
    "Synthetic Owner, 24 May 2023, 6:37:00 PM",
  );
  await page.screenshot({ path: testInfo.outputPath("skype-quotes.png") });

  // The quoted message is far up the chat: clicking the quote brings it into view
  await expect(page.locator('[data-message-id="q1"]')).toHaveCount(0);
  await quote.click();
  await expect(page.locator('[data-message-id="q1"]')).toBeInViewport();
  // The jump is in the URL and in browser history, like any other navigation
  await expect(page).toHaveURL(/messageId=q1$/);
  await page.goBack();
  await expect(page).not.toHaveURL(/messageId=q1/);
});

test("parsing a quote loads nothing it names, and a search match deep in a quote is visible", async ({ page }) => {
  const seconds = Math.floor(new Date(at(12, 0)).getTime() / 1000);
  const probe = `${CHATLENS_E2E_BASE_URL}quote-probe`;
  // Markup in a quote that would fetch something if it were ever put in the page
  const hostile =
    `<img src="${probe}-img.png"><video src="${probe}-video.mp4"></video>` +
    `<link rel="stylesheet" href="${probe}-style.css"><iframe src="${probe}-frame.html"></iframe>`;
  const lines = Array.from({ length: 12 }, (_, i) => `Synthetic line ${i + 1}`).join("\n");
  const data = JSON.parse(exportJson);
  data.conversations[0].MessageList = [
    message(
      "r1",
      OTHER,
      "Synthetic Other",
      at(12, 5),
      `<quote authorname="Synthetic Owner" timestamp="${seconds}" messageid="none">` +
        `<legacyquote>[${seconds}] Synthetic Owner: </legacyquote>${hostile}${lines}\nthe needle` +
        `<legacyquote>\n\n&lt;&lt;&lt; </legacyquote></quote>The synthetic answer`,
    ),
  ];
  const probed: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("quote-probe")) probed.push(request.url());
  });

  await page.goto(CHATLENS_E2E_BASE_URL);
  await uploadInput(page).setInputFiles({ ...upload, buffer: Buffer.from(JSON.stringify(data)) });
  const quote = page.locator('[data-message-id="r1"] [data-quote-text]');
  await expect(quote).toContainText("Synthetic line 1");
  // None of the quote's markup became elements
  await expect(page.locator('[data-message-id="r1"]').locator("img, video, iframe, link")).toHaveCount(0);

  // The match is on the 13th line of a quote that is cut to 6: searching shows it
  const cutHeight = (await quote.boundingBox())!.height;
  await page.getByRole("button", { name: "Search messages" }).click();
  await page.getByPlaceholder(/search/i).last().fill("needle");
  const mark = page.locator('[data-message-id="r1"] [data-quote-text] mark');
  await expect(mark).toHaveText("needle");
  await expect(mark).toBeInViewport();
  expect((await quote.boundingBox())!.height).toBeGreaterThan(cutHeight);

  expect(probed).toEqual([]);
});

test("a long message uses the width of a wide window", async ({ page }) => {
  const long = Array.from({ length: 60 }, (_, i) => `synthetic word${i}`).join(" ");
  const data = JSON.parse(exportJson);
  data.conversations[0].MessageList = [
    message("b", OWNER, "Synthetic Owner", at(12, 5), long),
    message("a", OTHER, "Synthetic Other", at(12, 0), long),
  ];
  await page.setViewportSize({ width: 1900, height: 800 });
  await page.goto(CHATLENS_E2E_BASE_URL);
  await uploadInput(page).setInputFiles({ ...upload, buffer: Buffer.from(JSON.stringify(data)) });

  await expect(page.locator("[data-skype-bubble]")).toHaveCount(2);
  // Each bubble takes a share of the conversation pane, not a fixed number of pixels
  const widths = await page.locator("[data-message-scroll-container]").evaluate((pane) => {
    const share = (id: string) =>
      pane.querySelector(`[data-message-id="${id}"] [data-skype-bubble]`)!.getBoundingClientRect().width /
      pane.getBoundingClientRect().width;
    return { other: share("a"), own: share("b") };
  });
  // Well beyond the 680px (under half of this pane) they used to stop at
  expect(widths.other).toBeGreaterThan(0.6);
  expect(widths.other).toBeLessThanOrEqual(0.8);
  expect(widths.own).toBeGreaterThan(0.6);
  expect(widths.own).toBeLessThanOrEqual(0.75);
});

for (const width of [320, 375, 768]) {
  test(`dates and times stay whole and clear of the bubbles in a ${width}px window`, async ({ page }, testInfo) => {
    const seconds = Math.floor(new Date(at(12, 57)).getTime() / 1000);
    const data = JSON.parse(exportJson);
    data.conversations[0].MessageList.unshift(
      // A call, then a reply and a second message from the owner (so one has no header)
      {
        ...message("7", OWNER, "Synthetic Owner", at(13, 40), ""),
        messagetype: "Event/Call",
        content: `<partlist type="ended" alt=""><part identity="${OTHER}"><name>Synthetic Other</name><duration>868</duration></part><part identity="${OWNER}"><name>Synthetic Owner</name><duration>868</duration></part></partlist>`,
      },
      message("6", OWNER, "Synthetic Owner", at(13, 20), "A second synthetic message of mine, long enough to need more than one line in a narrow window."),
      message(
        "5",
        OWNER,
        "Synthetic Owner",
        at(13, 20),
        `<quote author="live:x" authorname="Synthetic Owner" timestamp="${seconds}" conversation="${OTHER}" messageid="2" cuid="1">` +
          `<legacyquote>[${seconds}] Synthetic Owner: </legacyquote>Yes, I was told too. Thanks for letting me know.<legacyquote>\n\n&lt;&lt;&lt; </legacyquote></quote>A synthetic reply to it.`,
      ),
    );
    await page.setViewportSize({ width, height: 900 });
    await page.goto(CHATLENS_E2E_BASE_URL);
    await uploadInput(page).setInputFiles({ ...upload, buffer: Buffer.from(JSON.stringify(data)) });
    await expect(page.locator("[data-skype-row]")).toHaveCount(6);
    // The call has its date and time, to the second, like the messages
    await expect(page.locator("[data-event-time]")).toHaveText("24 May 2023, 1:40:00 PM");

    // Measured in one go, so that the list can't scroll between two measurements
    const rows = await page.locator("[data-skype-row]").evaluateAll((elements) =>
      elements.map((row) => {
        const box = (selector: string) => {
          const rect = row.querySelector(selector)?.getBoundingClientRect();
          return rect ? { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom } : null;
        };
        const rowBox = row.getBoundingClientRect();
        return {
          row: { left: rowBox.left, right: rowBox.right },
          bubble: box("[data-skype-bubble]"),
          time: box("[data-skype-time]"),
          meta: box("[data-skype-meta]"),
          copy: box(".chatlens-copy-link"),
          smiley: box("[data-skype-smiley]"),
          words: (row.querySelector("[data-skype-bubble]")?.textContent ?? "").length,
        };
      }),
    );
    type Rect = { left: number; right: number; top: number; bottom: number };
    const apart = (a: Rect, b: Rect) =>
      a.right <= b.left + 0.5 || b.right <= a.left + 0.5 || a.bottom <= b.top + 0.5 || b.bottom <= a.top + 0.5;
    expect(rows.some((row) => row.time)).toBe(true);
    for (const row of rows) {
      const parts = [row.bubble, row.time, row.meta, row.copy, row.smiley].filter((part): part is Rect => !!part);
      // Nothing runs out of the row, so nothing is clipped
      for (const part of parts) {
        expect(part.left).toBeGreaterThanOrEqual(row.row.left - 0.5);
        expect(part.right).toBeLessThanOrEqual(row.row.right + 0.5);
      }
      // Nothing lies over anything else
      for (const [i, a] of parts.entries()) for (const b of parts.slice(i + 1)) expect(apart(a, b)).toBe(true);
      // A long message keeps a bubble wide enough to read, whatever is beside it
      if (row.bubble && row.words > 60) {
        expect(row.bubble.right - row.bubble.left).toBeGreaterThan(Math.min(360, (row.row.right - row.row.left) * 0.6));
      }
    }
    // The pane doesn't scroll sideways
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`skype-${width}.png`) });
  });
}

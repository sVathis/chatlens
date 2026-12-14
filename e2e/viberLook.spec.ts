import { expect, test } from "@playwright/test";
import { crc32, deflateSync } from "node:zlib";
import { CHATLENS_E2E_BASE_URL } from "../playwright.config";
import type { ViberExport, ViberMessage } from "../src/sources/viber/types";
import { overlaps, uploadInput } from "./helpers";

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
const messages: ViberMessage[] = [
  text("me", at(14, 32), "A synthetic message of mine that runs over two lines, so the bubble's width and its lines can be compared with Viber's.", { edited: true }),
  text("alice", at(14, 37), "Short synthetic reply."),
  text("alice", at(14, 37), "Another synthetic line."),
];
messages.push(
  text("me", at(14, 38), "Answering the short one.", {
    replyTo: { text: "Short synthetic reply.", messageId: messages[1].id },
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
  await expect(page.locator("[data-viber-row]")).toHaveCount(5);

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
  await expect(page.locator("[data-viber-heart]")).toHaveCount(5);
  // My reply quotes Alice, by name, in a darker blue panel, with the reply arrow
  const reply = bubbles.nth(3);
  await expect(reply.locator("[data-quote-author]")).toHaveText("Alice Example");
  await expect(reply.locator("[data-quote]")).toHaveCSS("background-color", "rgb(204, 227, 249)");
  await expect(reply.locator("[data-reply-mark]")).toBeVisible();
  // The call: a grey pill with white text that can be read
  const call = page.locator("[data-viber-call]");
  await expect(call).toContainText("Call with Alice Example");
  await expect(call.locator("[data-call-time]")).toHaveText("24 May 2023, 8:37:00 PM");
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
      await expect(page.locator("[data-viber-row]")).toHaveCount(5);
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
      // The call's date and time fit in its pill: each unbreakable half, not only the
      // line that holds them (which can fit while its text runs out of it)
      const call = await page.locator("[data-viber-call]").evaluate((pill) => {
        const box = pill.getBoundingClientRect();
        const time = pill.querySelector("[data-call-time]")!;
        const parts = [time, ...time.querySelectorAll(".date-time-part")].map((part) => {
          const rect = part.getBoundingClientRect();
          return rect.width > 0 && rect.left >= box.left && rect.right <= box.right;
        });
        return { inside: parts, text: time.textContent };
      });
      expect(call).toEqual({ inside: [true, true, true], text: "24 September 2023, 8:37:00 PM" });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await page.screenshot({ path: testInfo.outputPath(`viber-${chat.type}-${width}.png`) });
    }
  });
}

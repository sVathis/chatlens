import { expect, test } from "@playwright/test";
import { crc32, deflateSync } from "node:zlib";
import { CHATLENS_E2E_BASE_URL } from "../playwright.config";
import { uploadInput } from "./helpers";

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
    "Synthetic Other, 12:48 PM",
    "12:57 PM",
    "Synthetic Other, 1:12 PM",
  ]);
  // Two runs of the other person's messages, each with one picture
  await expect(page.locator("[data-skype-row] [data-skype-avatar]")).toHaveCount(2);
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
  await expect(page.locator("[data-skype-avatar][data-has-picture]")).toHaveCount(3);
  await expect(page.locator("[data-skype-row] [data-skype-avatar] img").first()).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("skype-picture.png") });

  // Kept in this browser: still there after a reload
  await page.reload();
  await uploadInput(page).setInputFiles(upload);
  await expect(page.locator("[data-skype-avatar][data-has-picture]")).toHaveCount(3);

  // And removed through the same menu
  await page.getByRole("button", { name: "Picture of Synthetic Other" }).first().click();
  await page.getByRole("menuitem", { name: "Remove picture" }).click();
  await expect(page.locator("[data-skype-avatar][data-has-picture]")).toHaveCount(0);

  await page.emulateMedia({ colorScheme: "dark" });
  await page.reload();
  await uploadInput(page).setInputFiles(upload);
  await expect(rows).toHaveCount(4);
  await page.screenshot({ path: testInfo.outputPath("skype-dark.png") });
});

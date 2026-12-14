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
    "Synthetic Other, 12:48 PM",
    "12:57 PM",
    "Synthetic Other, 1:12 PM",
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
  await expect(time).toHaveText("1:12 PM");
  await expect(time).toHaveCSS("opacity", "0");
  await second.hover();
  await expect(time).toHaveCSS("opacity", "1");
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

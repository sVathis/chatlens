import { expect, test, type Page } from "@playwright/test";
import { CHATLENS_E2E_LIBRARY_URL } from "../playwright.config";
import { linkedMessage, pythonStyleUrl } from "./helpers";

// ChatLens with a server library behind it (see playwright.config.ts): two synthetic
// archives kept by a ChatLens server, which e2e/server/start.ts fills. Nothing is uploaded.

const SKYPE_CONVERSATION = "8:live:.cid.synthetic-other";
const SKYPE_GROUP = "19:synthetic.group_01@thread.skype";
const VIBER_DIRECT = "viber:10";
const VIBER_PHOTO_MESSAGE = "104";
// Chronological message n of the synthetic Skype conversation (fixtures/syntheticExport.ts)
const skypeMessage = (n: number) => `${1600000000000 + n * 1000}`;

const entry = (page: Page, conversationId: string) =>
  page.locator(`[data-conversation-id="${conversationId}"]`);
const message = (page: Page, messageId: string) => page.locator(`[data-message-id="${messageId}"]`);
const picker = (page: Page) => page.locator("[data-archive-picker]");

/** Every request the page makes for a conversation's messages. */
function watchConversationRequests(page: Page): string[] {
  const asked: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname.endsWith("/conversation")) asked.push(url.searchParams.get("id") ?? "");
  });
  return asked;
}

test("opens the library without an upload, and reads a conversation when it is opened", async ({ page }) => {
  const asked = watchConversationRequests(page);
  await page.goto(CHATLENS_E2E_LIBRARY_URL);

  // The most recently stored archive, straight away: no upload screen
  await expect(entry(page, VIBER_DIRECT)).toBeVisible();
  await expect(page.getByText("Upload Your Chat Export")).toHaveCount(0);
  await expect(page.locator("[data-message-id]").first()).toBeVisible();
  await expect(picker(page)).toHaveValue(/.+/);
  await expect(picker(page).locator("option")).toHaveText(["Viber · synthetic", "Skype · synthetic"]);

  // Only the conversation on screen has been read
  expect(asked).toHaveLength(1);

  await picker(page).selectOption({ label: "Skype · synthetic" });
  await expect(entry(page, SKYPE_GROUP)).toBeVisible();
  await expect(entry(page, VIBER_DIRECT)).toHaveCount(0);
  // Listed with its count before it is read
  await expect(entry(page, SKYPE_GROUP)).toContainText("120");

  await entry(page, SKYPE_GROUP).click();
  await expect(page.locator("[data-message-id]").first()).toBeVisible();
  expect(asked.filter((id) => id === SKYPE_GROUP)).toHaveLength(1);
});

test("is there again in a new tab, with nothing loaded by hand", async ({ context }) => {
  const first = await context.newPage();
  await first.goto(CHATLENS_E2E_LIBRARY_URL);
  await expect(entry(first, VIBER_DIRECT)).toBeVisible();

  const second = await context.newPage();
  await second.goto(CHATLENS_E2E_LIBRARY_URL);
  await expect(entry(second, VIBER_DIRECT)).toBeVisible();
  await second.reload();
  await expect(entry(second, VIBER_DIRECT)).toBeVisible();
});

test("a link opens the archive it points into, at the linked message", async ({ page }) => {
  const target = { conversationId: SKYPE_CONVERSATION, messageId: skypeMessage(20) };
  // The Viber archive is the one the library opens by default; the link is into Skype
  await page.goto(pythonStyleUrl(CHATLENS_E2E_LIBRARY_URL, target));

  await expect(linkedMessage(page, target.messageId)).toBeVisible();
  await expect(picker(page).locator("option:checked")).toHaveText("Skype · synthetic");

  // A later link into the other archive switches to it, in the same tab
  await page.evaluate(
    ([c, m]) => {
      window.location.hash = `conversationId=${encodeURIComponent(c)}&messageId=${encodeURIComponent(m)}`;
    },
    [VIBER_DIRECT, VIBER_PHOTO_MESSAGE],
  );
  await expect(linkedMessage(page, VIBER_PHOTO_MESSAGE)).toBeVisible();
  await expect(picker(page).locator("option:checked")).toHaveText("Viber · synthetic");
});

test("an archive chosen by hand stays on screen, whatever link came before", async ({ page }) => {
  const target = { conversationId: SKYPE_CONVERSATION, messageId: skypeMessage(20) };
  await page.goto(pythonStyleUrl(CHATLENS_E2E_LIBRARY_URL, target));
  await expect(linkedMessage(page, target.messageId)).toBeVisible();

  await picker(page).selectOption({ label: "Viber · synthetic" });

  await expect(entry(page, VIBER_DIRECT)).toBeVisible();
  // The link is left behind, so nothing takes the user back to the archive it pointed into
  await expect.poll(() => new URL(page.url()).hash).toBe("");
  await page.waitForTimeout(500);
  await expect(picker(page).locator("option:checked")).toHaveText("Viber · synthetic");
  await expect(entry(page, SKYPE_GROUP)).toHaveCount(0);
  await expect(page.getByText("Could not open link")).toHaveCount(0);

  // Back returns to the link, and to its archive
  await page.goBack();
  await expect(linkedMessage(page, target.messageId)).toBeVisible();
  await expect(picker(page).locator("option:checked")).toHaveText("Skype · synthetic");
});

test("shows a picture straight from the server", async ({ page }) => {
  await page.goto(
    pythonStyleUrl(CHATLENS_E2E_LIBRARY_URL, {
      conversationId: VIBER_DIRECT,
      messageId: VIBER_PHOTO_MESSAGE,
    }),
  );

  const picture = message(page, VIBER_PHOTO_MESSAGE).locator("img").first();
  await expect(picture).toBeVisible();
  // Served by the library, not copied into the page
  await expect(picture).toHaveAttribute("src", /^\/api\/archives\/\d+\/media\?key=/);
  await expect
    .poll(() => picture.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth))
    .toBe(1);
});

test("a picture chosen for a contact is kept by the server, and shows in another browser", async ({ page, browser }) => {
  // A real 1x1 PNG
  const picture = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
    "base64",
  );
  const link = pythonStyleUrl(CHATLENS_E2E_LIBRARY_URL, {
    conversationId: SKYPE_CONVERSATION,
    messageId: skypeMessage(20),
  });
  const withPicture = (target: Page) => target.locator("[data-contact-avatar][data-has-picture]");
  const stored: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "PUT" && new URL(request.url()).pathname === "/api/avatars/picture") stored.push(request.url());
  });

  await page.goto(link);
  await expect(linkedMessage(page, skypeMessage(20))).toBeVisible();
  await page.getByRole("button", { name: /^Picture of / }).first().click();
  const chooser = page.waitForEvent("filechooser");
  // "Change" when the other browser these tests run in got here first: they share the server
  await page.getByRole("menuitem", { name: /^(Choose|Change) picture…$/ }).click();
  await (await chooser).setFiles({ name: "face.png", mimeType: "image/png", buffer: picture });

  await expect(withPicture(page).first()).toBeVisible();
  // Sent to the server, and not marked as lasting only until the page closes
  await expect.poll(() => stored.length).toBe(1);
  await expect(page.locator("[data-contact-avatar][data-picture-unsaved]")).toHaveCount(0);

  // A browser that has never been here: nothing of its own to show it from
  const elsewhere = await browser.newContext();
  try {
    const other = await elsewhere.newPage();
    await other.goto(link);
    await expect(linkedMessage(other, skypeMessage(20))).toBeVisible();
    await expect(withPicture(other).first()).toBeVisible();
    await expect
      .poll(() => withPicture(other).first().locator("img").evaluate((img: HTMLImageElement) => img.naturalWidth))
      .toBe(1);
  } finally {
    await elsewhere.close();
  }
});

test("an export opened by hand is shown beside the library, and the library is a choice away", async ({ page }) => {
  await page.goto(pythonStyleUrl(CHATLENS_E2E_LIBRARY_URL, { conversationId: "8:nobody", messageId: "1" }));
  // No archive has the conversation: the link's error offers to load another export
  await page.getByRole("button", { name: "Load another export" }).click();
  await expect(page.getByText("Upload Your Chat Export")).toBeVisible();

  await picker(page).selectOption({ label: "Skype · synthetic" });
  await expect(entry(page, SKYPE_GROUP)).toBeVisible();
});

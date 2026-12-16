import { expect, test, type Page } from "@playwright/test";
import { CHATLENS_E2E_IMPORT_URL } from "../playwright.config";

// Importing into a server library from the Library screen, against a real ChatLens server
// with source folders (see e2e/server/start.ts). Both browsers use the same server at the
// same time, so each imports the Skype export set aside for it, and removes it again.

const SKYPE_GROUP = "19:synthetic.group_01@thread.skype";
const EXPORT_DATE: Record<string, string> = { chromium: "2021-01-01", firefox: "2022-02-02" };

const screen = (page: Page) => page.locator("[data-library-screen]");
const entry = (page: Page, conversationId: string) =>
  page.locator(`[data-conversation-id="${conversationId}"]`);

test("imports an export from the server's folder, shows it, and removes it again", async ({ page, browserName }) => {
  const label = `Skype · live:.cid.synthetic-owner · ${EXPORT_DATE[browserName]}`;
  const exportRow = screen(page).locator(`[data-library-export="${browserName}"]`);
  const archiveRow = screen(page).locator("[data-library-archive]").filter({ hasText: label });

  await page.goto(CHATLENS_E2E_IMPORT_URL);
  await page.locator("[data-library-button]").click();
  await expect(screen(page)).toBeVisible();

  // What the folders hold, Gmail's included, which is listed but not read
  await expect(exportRow).toBeVisible();
  await expect(screen(page).locator('[data-library-source="viber"] [data-library-export="phone"]')).toBeVisible();
  await expect(screen(page).locator('[data-library-source="gmail"]')).toContainText("Not supported yet");
  await expect(archiveRow).toHaveCount(0);

  // Nothing is imported before the preview is confirmed
  await exportRow.getByRole("button", { name: "Import" }).click();
  const preview = screen(page).locator('[data-import-preview="new"]');
  await expect(preview).toContainText(label);
  await expect(preview).toContainText("3 conversations");
  await expect(archiveRow).toHaveCount(0);

  await preview.getByRole("button", { name: "Import" }).click();
  await expect(screen(page).locator('[data-import-done="new"]')).toContainText(label);
  await expect(archiveRow).toBeVisible();
  await expect(archiveRow.locator("[data-import-log]")).toContainText(browserName);

  // The same export a second time is recognised
  await screen(page).locator("[data-import-done]").getByRole("button", { name: "Done" }).click();
  await exportRow.getByRole("button", { name: "Import" }).click();
  await expect(screen(page).locator('[data-import-preview="already-imported"]')).toContainText("already in the library");
  await screen(page).locator("[data-import-preview]").getByRole("button", { name: "Open it" }).click();

  // On screen, read from the library
  await expect(screen(page)).toHaveCount(0);
  await expect(entry(page, SKYPE_GROUP)).toBeVisible();
  await expect(page.locator("[data-message-id]").first()).toBeVisible();

  // And still there after a reload: it is kept by the server, not by this page
  await page.reload();
  await page.locator("[data-library-button]").click();
  await expect(archiveRow).toBeVisible();

  // Removing asks first
  await archiveRow.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(screen(page).locator("[data-remove-confirm]")).toContainText(`Remove ${label}?`);
  await screen(page).getByRole("button", { name: "Keep it" }).click();
  await expect(archiveRow).toBeVisible();

  await archiveRow.getByRole("button", { name: "Remove", exact: true }).click();
  await screen(page).getByRole("button", { name: "Remove it" }).click();
  await expect(archiveRow).toHaveCount(0);
  // The export it came from is still offered
  await expect(exportRow).toBeVisible();
});

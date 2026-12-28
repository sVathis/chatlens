import { expect, test, type Page } from "@playwright/test";
import { CHATLENS_E2E_BASE_URL, CHATLENS_E2E_LIBRARY_URL } from "../playwright.config";
import { linkedMessage } from "./helpers";

// The Findings screen over the synthetic library's made-up analyses (e2e/server/start.ts):
// three findings about the Viber archive's chat with Alice (one of them about a message
// no archive has) and one about the Skype archive.

const VIBER_DIRECT = "viber:10";
const SKYPE_MESSAGE = String(1600000000000 + 7 * 1000);

const screen = (page: Page) => page.locator("[data-findings-screen]");
const cards = (page: Page) => screen(page).locator("[data-finding]");
const card = (page: Page, messageId: string) => screen(page).locator(`[data-finding-message="${messageId}"]`);
const picker = (page: Page) => page.locator("[data-archive-picker]");

async function openFindings(page: Page) {
  await page.goto(CHATLENS_E2E_LIBRARY_URL);
  await expect(page.locator(`[data-conversation-id="${VIBER_DIRECT}"]`)).toBeVisible();
  await page.locator("[data-findings-button]").click();
  await expect(cards(page)).toHaveCount(4);
}

test("lists the findings the gravest first, with what the analysis said", async ({ page }) => {
  await openFindings(page);

  await expect(screen(page).locator("[data-findings-total]")).toHaveAttribute("data-findings-total", "4");
  await expect(cards(page).locator("[data-finding-severity]")).toHaveText(["High", "Medium", "Medium", "Low"]);

  const gravest = cards(page).first();
  await expect(gravest.locator("[data-finding-category]")).toHaveText("Threat");
  await expect(gravest.locator("[data-finding-quote]")).toContainText("Meet at 5pm?");
  await expect(gravest).toContainText("A made-up reason for message 103.");
  await expect(gravest).toContainText("A made-up caveat.");
  await expect(gravest).toContainText("viber-analysis-1");

  // A message no archive has is listed, and can't be opened
  await expect(card(page, "5555").locator("[data-finding-missing]")).toBeVisible();
  await expect(card(page, "5555").locator("[data-finding-open]")).toHaveCount(0);
});

test("narrows the findings by analysis, severity and words", async ({ page }) => {
  await openFindings(page);

  await screen(page).locator("[data-findings-run]").selectOption("skype-analysis-1");
  await expect(cards(page)).toHaveCount(1);
  await expect(card(page, SKYPE_MESSAGE)).toBeVisible();

  await screen(page).locator("[data-findings-run]").selectOption("");
  await expect(cards(page)).toHaveCount(4);
  await screen(page).getByText("Low", { exact: true }).first().click();
  await expect(cards(page)).toHaveCount(1);
  await expect(card(page, "101")).toBeVisible();
  await screen(page).getByText("Low", { exact: true }).first().click();
  await expect(cards(page)).toHaveCount(4);

  await screen(page).locator("[data-findings-search]").fill("5PM");
  await expect(cards(page)).toHaveCount(1);
  await expect(card(page, "103")).toBeVisible();
  await screen(page).locator("[data-findings-search]").fill("nothing says this");
  await expect(screen(page).locator("[data-findings-empty]")).toBeVisible();
});

test("opens a finding's message, in the archive that has it", async ({ page }) => {
  await openFindings(page);
  await expect(picker(page).locator("option:checked")).toHaveText("Viber · synthetic");

  // In the archive on screen
  await card(page, "103").locator("[data-finding-open]").click();
  await expect(screen(page)).toHaveCount(0);
  await expect(linkedMessage(page, "103")).toBeVisible();
  expect(new URL(page.url()).hash).toBe("#conversationId=viber%3A10&messageId=103");

  // In the other archive: it is opened, and the message shown there
  await page.locator("[data-findings-button]").click();
  await card(page, SKYPE_MESSAGE).locator("[data-finding-open]").click();
  await expect(linkedMessage(page, SKYPE_MESSAGE)).toBeVisible();
  await expect(picker(page).locator("option:checked")).toHaveText("Skype · synthetic");

  // Back returns to the message before it
  await page.goBack();
  await expect(linkedMessage(page, "103")).toBeVisible();
  await expect(picker(page).locator("option:checked")).toHaveText("Viber · synthetic");
});

test("reads the findings folder again when asked", async ({ page }) => {
  await openFindings(page);
  await screen(page).locator("[data-findings-rescan]").click();
  await expect(screen(page).locator("[data-findings-scanned]")).toContainText("Nothing has changed");
  await expect(cards(page)).toHaveCount(4);
});

test("has no Findings button without a server", async ({ page }) => {
  await page.goto(CHATLENS_E2E_BASE_URL);
  await expect(page.getByText("Upload Your Chat Export")).toBeVisible();
  await expect(page.locator("[data-findings-button]")).toHaveCount(0);
});

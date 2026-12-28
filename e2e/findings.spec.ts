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

// --- Marks on the messages that have a finding, and their switch ---------------------

const row = (page: Page, messageId: string) => page.locator(`[data-message-id="${messageId}"]`);
const marks = (page: Page) => page.locator("[data-finding-mark]");
const marksSwitch = (page: Page) => screen(page).getByRole("switch", { name: "Mark messages that have a finding" });

/**
 * Where each message on screen is in the list, and its bubble within its row, to the
 * pixel: by message ID. Not where it is in the window, which scrolling changes.
 */
const rowBoxes = (page: Page) =>
  page.locator(".chatlens-message-row").evaluateAll((rows) =>
    Object.fromEntries(
      rows.map((element) => {
        const bubble = element.firstElementChild!.getBoundingClientRect();
        const box = element.getBoundingClientRect();
        return [
          element.getAttribute("data-message-id") ?? "",
          [
            (element.parentElement as HTMLElement).style.top,
            box.width,
            box.height,
            bubble.x - box.x,
            bubble.y - box.y,
            bubble.width,
            bubble.height,
          ],
        ];
      }),
    ),
  );

async function openChatWithAlice(page: Page) {
  await page.goto(`${CHATLENS_E2E_LIBRARY_URL}#conversationId=${encodeURIComponent(VIBER_DIRECT)}`);
  await expect(row(page, "103")).toBeVisible();
}

test("marks the messages that have a finding, and says what the analysis said", async ({ page }) => {
  await openChatWithAlice(page);

  await expect(marks(page)).toHaveCount(2);
  await expect(row(page, "103").locator("[data-finding-mark]")).toHaveAttribute("data-finding-mark", "high");
  await expect(row(page, "101").locator("[data-finding-mark]")).toHaveAttribute("data-finding-mark", "low");
  await expect(row(page, "102").locator("[data-finding-mark]")).toHaveCount(0);

  await row(page, "103").locator("[data-finding-mark]").click();
  const popover = page.locator("[data-finding-popover]");
  await expect(popover).toContainText("Threat");
  await expect(popover).toContainText("Meet at 5pm?");
  await expect(popover).toContainText("A made-up reason for message 103.");
});

test("the switch takes every mark away, moves nothing, and stays off", async ({ page }) => {
  await openChatWithAlice(page);
  await expect(marks(page)).toHaveCount(2);
  const marked = await rowBoxes(page);

  await page.locator("[data-findings-button]").click();
  await expect(marksSwitch(page)).toBeChecked();
  await screen(page).getByText("Mark messages that have a finding").click();
  await expect(marksSwitch(page)).not.toBeChecked();
  await page.keyboard.press("Escape");
  await expect(screen(page)).toHaveCount(0);

  await expect(marks(page)).toHaveCount(0);
  await expect(page.locator("[data-finding-line], .chatlens-has-finding")).toHaveCount(0);
  // The marks took no room: every message is where it was with them
  const unmarked = await rowBoxes(page);
  const both = Object.keys(marked).filter((id) => id in unmarked);
  expect(both).toEqual(expect.arrayContaining(["101", "102", "103"]));
  for (const id of both) expect(unmarked[id], `message ${id}`).toEqual(marked[id]);

  // Off is kept, and while it is off the server isn't asked about the conversation
  const asked: string[] = [];
  page.on("request", (request) => {
    if (/\/archives\/\d+\/findings/.test(new URL(request.url()).pathname)) asked.push(request.url());
  });
  await page.reload();
  await expect(row(page, "103")).toBeVisible();
  await page.waitForTimeout(500);
  await expect(marks(page)).toHaveCount(0);
  expect(asked).toEqual([]);

  // And on again brings them back
  await page.locator("[data-findings-button]").click();
  await screen(page).getByText("Mark messages that have a finding").click();
  await page.keyboard.press("Escape");
  await expect(marks(page)).toHaveCount(2);
});

/**
 * For each mark on screen: whether it and its line lie in its row's gutters, clear of the
 * box the look draws the message in (its row's content box), however wide the bubble.
 */
const marksClearOfMessages = (page: Page) =>
  page.locator(".chatlens-has-finding").evaluateAll((rows) =>
    rows.map((row) => {
      const look = row.firstElementChild as HTMLElement;
      const style = getComputedStyle(look);
      const box = look.getBoundingClientRect();
      const content = {
        left: box.left + parseFloat(style.paddingLeft),
        right: box.right - parseFloat(style.paddingRight),
      };
      const rowBox = row.getBoundingClientRect();
      const clear = (element: Element | null) => {
        if (!element) return "missing";
        const { left, right } = element.getBoundingClientRect();
        if (left < rowBox.left || right > rowBox.right) return "outside the row";
        return right <= content.left || left >= content.right ? "clear" : "over the message";
      };
      return {
        id: row.getAttribute("data-message-id"),
        flag: clear(row.querySelector("[data-finding-mark]")),
        line: clear(row.querySelector("[data-finding-line]")),
      };
    }),
  );

test("lays the marks beside the messages, never over them, in every look", async ({ page }) => {
  // The Viber look, with Alice's message and the owner's own
  await openChatWithAlice(page);
  await expect(marks(page)).toHaveCount(2);
  for (const mark of await marksClearOfMessages(page)) {
    expect(mark, `message ${mark.id}`).toMatchObject({ flag: "clear", line: "clear" });
  }

  // The Skype look, whose bubbles may be as wide as the row
  await page.locator("[data-findings-button]").click();
  await card(page, SKYPE_MESSAGE).locator("[data-finding-open]").click();
  await expect(linkedMessage(page, SKYPE_MESSAGE)).toBeVisible();
  await expect(row(page, SKYPE_MESSAGE).locator("[data-finding-mark]")).toHaveCount(1);
  const skype = await marksClearOfMessages(page);
  expect(skype.map((mark) => mark.id)).toContain(SKYPE_MESSAGE);
  for (const mark of skype) {
    expect(mark, `message ${mark.id}`).toMatchObject({ flag: "clear", line: "clear" });
  }
});

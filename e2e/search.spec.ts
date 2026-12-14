import { writeFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { CHATLENS_E2E_BASE_URL } from "../playwright.config";
import {
  CONVERSATION_ID,
  GROUP_CONVERSATION_ID,
  createSyntheticConversation,
  createSyntheticExport,
  messageIdFor,
} from "../src/__tests__/fixtures/syntheticExport";
import { uploadInput } from "./helpers";

// Far more than the viewer loads at first (50), so the oldest messages are only found if
// a search covers the whole conversation
const COUNT = 1200;
const OLDEST = messageIdFor(0);

test("a search covers the whole conversation, not only the messages loaded so far", async ({
  page,
}, testInfo) => {
  const { conversation } = createSyntheticConversation(COUNT);
  // Words that are only in the oldest message
  conversation.MessageList.find((message) => message.id === OLDEST)!.content =
    "Synthetic needle in the oldest message";
  const exportPath = testInfo.outputPath("conversation.json");
  await writeFile(exportPath, JSON.stringify(conversation));

  await page.goto(CHATLENS_E2E_BASE_URL);
  await uploadInput(page).setInputFiles(exportPath);
  await expect(page.locator(`[data-message-id="${messageIdFor(COUNT - 1)}"]`)).toBeInViewport();
  // The oldest message isn't loaded: more can still be loaded
  await expect(page.locator(`[data-message-id="${OLDEST}"]`)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Load all messages" })).toBeVisible();

  await page.getByRole("button", { name: "Search messages" }).click();
  const search = page.getByPlaceholder("Search messages...");
  await search.fill("needle in the oldest");

  // Found, although it was 1,150 messages beyond what was loaded
  const found = page.locator(`[data-message-id="${OLDEST}"]`);
  await expect(found).toBeVisible();
  await expect(found.locator("mark")).toHaveText("needle in the oldest");
  await expect(page.locator("[data-message-id]")).toHaveCount(1);
  await expect(page.getByText("1 / 1")).toBeVisible();
  // Everything is loaded now
  await expect(page.getByRole("button", { name: "Load all messages" })).toHaveCount(0);

  // A search for something that isn't there says so, once the whole conversation is covered
  await search.fill("nowhere to be found");
  await expect(page.getByText('No messages found matching "nowhere to be found"')).toBeVisible();
  await expect(page.locator("[data-search-pending]")).toHaveCount(0);

  // Clearing the search brings the conversation back
  await search.fill("");
  await expect(page.locator("[data-message-id]").first()).toBeVisible();
  await expect(page.getByText("No messages found")).toHaveCount(0);
  // Outside a search, messages have no "Go to original" button
  await expect(page.locator("[data-go-to-original]")).toHaveCount(0);

  // From a result to the message where it is in the conversation
  await search.fill("message number 700");
  const result = page.locator(`[data-message-id="${messageIdFor(700)}"]`);
  await expect(page.locator("[data-message-id]")).toHaveCount(1);
  // Nothing is left to load: no "loading older messages" note stays behind
  await expect(page.getByText("Loading older messages...")).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath("search-result.png") });
  const beforeJump = page.url();
  await result.getByRole("button", { name: "Go to original" }).click();
  // The URL names the message, as the store does: a reload would open the same place
  await expect(page).toHaveURL(new RegExp(`messageId=${messageIdFor(700)}$`));
  // The search is over, and the message is on screen among its neighbours, highlighted
  // (The closed search bar is collapsed, not removed: its button says whether it is open)
  const searchButton = page.getByRole("button", { name: "Search messages" });
  await expect(searchButton).toHaveAttribute("data-variant", "subtle");
  await expect(search).toHaveValue("");
  await expect(result).toBeInViewport();
  await expect(result).toHaveAttribute("data-deeplink-target", "true");
  await expect(page.locator(`[data-message-id="${messageIdFor(699)}"]`)).toBeVisible();
  await expect(page.locator(`[data-message-id="${messageIdFor(701)}"]`)).toBeVisible();
  await expect(page.locator("[data-go-to-original]")).toHaveCount(0);
  // Opening the search again starts empty
  await searchButton.click();
  await expect(searchButton).toHaveAttribute("data-variant", "filled");
  await expect(search).toHaveValue("");
  await searchButton.click();

  // The jump is a step in browser history: Back returns to before it, Forward to the message
  await page.goBack();
  await expect(page).toHaveURL(beforeJump);
  await expect(result).not.toHaveAttribute("data-deeplink-target", "true");
  await page.goForward();
  await expect(page).toHaveURL(new RegExp(`messageId=${messageIdFor(700)}$`));
  await expect(result).toBeInViewport();
  await expect(result).toHaveAttribute("data-deeplink-target", "true");
});

test("a search covers a whole Viber conversation too", async ({ page }) => {
  // A synthetic Viber export: one chat of 600 messages, oldest first as the exporter writes them
  const start = new Date(2023, 0, 1, 8, 0).getTime();
  const messages = Array.from({ length: 600 }, (_, n) => ({
    id: 1000 + n,
    timestamp: start + n * 3_600_000,
    authorId: n % 3 === 0 ? 1 : 2,
    outgoing: n % 3 === 0,
    kind: "text",
    text: n === 0 ? "Synthetic needle in the oldest message" : `Synthetic message number ${n}`,
  }));
  const data = {
    format: "viberpc-export",
    version: 1,
    exportedAt: "2024-01-01T00:00:00Z",
    self: { contactIds: [1], name: "Me Synthetic", number: "+10000000001" },
    contacts: {
      "1": { name: "Me Synthetic", number: "+10000000001" },
      "2": { name: "Alice Example", number: "+10000000002" },
    },
    chats: [{ id: 10, title: "Alice Example", type: "direct", memberIds: [2], messages }],
  };

  await page.goto(CHATLENS_E2E_BASE_URL);
  await uploadInput(page).setInputFiles({
    name: "viber_export.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(data)),
  });
  await expect(page.locator('[data-message-id="1599"]')).toBeInViewport();
  await expect(page.locator('[data-message-id="1000"]')).toHaveCount(0);

  await page.getByRole("button", { name: "Search messages" }).click();
  await page.getByPlaceholder("Search messages...").fill("needle in the oldest");

  const found = page.locator('[data-message-id="1000"]');
  await expect(found).toBeVisible();
  await expect(found.locator("mark")).toHaveText("needle in the oldest");
  await expect(page.locator("[data-message-id]")).toHaveCount(1);

  // And from the result to where it is in the chat: the very start, with what followed it
  await found.getByRole("button", { name: "Go to original" }).click();
  await expect(found).toBeInViewport();
  await expect(found).toHaveAttribute("data-deeplink-target", "true");
  await expect(page.locator('[data-message-id="1001"]')).toBeVisible();
  await expect(page.locator("[data-go-to-original]")).toHaveCount(0);
});

test("a search stays with its conversation and perspective: it loads nothing elsewhere", async ({
  page,
}, testInfo) => {
  // Two conversations of different sizes: a group of 120 messages and a chat of 400
  const exportPath = testInfo.outputPath("export.json");
  await writeFile(exportPath, JSON.stringify(createSyntheticExport(400).exportData));
  await page.goto(CHATLENS_E2E_BASE_URL);
  await uploadInput(page).setInputFiles(exportPath);

  const entry = (id: string) => page.locator(`[data-conversation-id="${id}"]`);
  const loadAll = page.getByRole("button", { name: "Load all messages" });
  const searchButton = page.getByRole("button", { name: "Search messages" });
  const search = page.getByPlaceholder("Search messages...");

  // Search in the group: all of it gets loaded
  await entry(GROUP_CONVERSATION_ID).click();
  await expect(loadAll).toBeVisible();
  await searchButton.click();
  await search.fill("message number 7");
  await expect(page.locator("mark").first()).toBeVisible();
  await expect(loadAll).toHaveCount(0);

  // Open the larger chat while that search is still on: nobody searched here, so it
  // opens as any conversation does, with only its newest messages loaded
  await entry(CONVERSATION_ID).click();
  await expect(page.locator(`[data-message-id="${messageIdFor(399)}"]`)).toBeInViewport();
  await expect(loadAll).toBeVisible();
  await expect(page.locator(`[data-message-id="${messageIdFor(0)}"]`)).toHaveCount(0);
  await expect(page.locator("mark")).toHaveCount(0);
  await expect(search).toHaveValue("");
  // A moment later, still so (the old search can't catch up with this conversation)
  await page.waitForTimeout(500);
  await expect(loadAll).toBeVisible();

  // Search here, then swap roles: the search ends with the perspective it was made in,
  // and the swapped view starts with only its newest messages too
  await searchButton.click();
  await search.fill("message number 39");
  await expect(page.locator("mark").first()).toBeVisible();
  await expect(loadAll).toHaveCount(0);
  await page.getByRole("button", { name: "View from other person's perspective" }).click();
  await expect(page.locator(`[data-message-id="${messageIdFor(399)}"]`)).toBeInViewport();
  await expect(page.locator("mark")).toHaveCount(0);
  await expect(search).toHaveValue("");
  await expect(loadAll).toBeVisible();
  await page.waitForTimeout(500);
  await expect(loadAll).toBeVisible();
});

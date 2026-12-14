import { expect, test } from "@playwright/test";
import { CHATLENS_E2E_BASE_URL } from "../playwright.config";

test("follows the browser's light or dark setting until the user chooses, and can go back to it", async ({
  page,
}) => {
  const html = page.locator("html");
  const shown = () => expect(html);
  // The one in the sidebar (the page has it again in the top bar, behind the sidebar on
  // a wide screen)
  const button = page.getByRole("navigation").getByRole("button", { name: "Color scheme" });
  const choose = async (name: string) => {
    await button.click();
    await page.getByRole("menuitem", { name }).click();
  };
  const bodyIsDark = () =>
    page.evaluate(() => {
      const [r, g, b] = getComputedStyle(document.body).backgroundColor.match(/\d+/g)!.map(Number);
      return r + g + b < 3 * 128;
    });

  // By default: whatever the browser says, and it follows a change there at once
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto(CHATLENS_E2E_BASE_URL);
  await shown().toHaveAttribute("data-mantine-color-scheme", "dark");
  expect(await bodyIsDark()).toBe(true);
  await page.emulateMedia({ colorScheme: "light" });
  await shown().toHaveAttribute("data-mantine-color-scheme", "light");
  expect(await bodyIsDark()).toBe(false);

  // The menu says which choice is in force
  await button.click();
  await expect(page.getByRole("menuitem", { name: "Match browser" })).toHaveAttribute("aria-current", "true");
  await expect(page.getByRole("menuitem", { name: "Dark" })).not.toHaveAttribute("aria-current", "true");
  await page.keyboard.press("Escape");

  // Overridden: dark, although the browser says light
  await choose("Dark");
  await shown().toHaveAttribute("data-mantine-color-scheme", "dark");
  expect(await bodyIsDark()).toBe(true);
  // The browser's setting no longer matters, and the choice is kept across a reload
  await page.emulateMedia({ colorScheme: "light" });
  await page.reload();
  await shown().toHaveAttribute("data-mantine-color-scheme", "dark");
  await button.click();
  await expect(page.getByRole("menuitem", { name: "Dark" })).toHaveAttribute("aria-current", "true");
  await page.keyboard.press("Escape");

  // And the other way: light, although the browser says dark
  await page.emulateMedia({ colorScheme: "dark" });
  await choose("Light");
  await shown().toHaveAttribute("data-mantine-color-scheme", "light");
  expect(await bodyIsDark()).toBe(false);

  // Back to the browser's setting, which is followed again from then on
  await choose("Match browser");
  await shown().toHaveAttribute("data-mantine-color-scheme", "dark");
  await page.emulateMedia({ colorScheme: "light" });
  await shown().toHaveAttribute("data-mantine-color-scheme", "light");
  await page.reload();
  await shown().toHaveAttribute("data-mantine-color-scheme", "light");
});

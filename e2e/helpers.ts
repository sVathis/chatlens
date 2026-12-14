import type { Locator, Page } from "@playwright/test";
import type { DeepLinkTarget } from "../src/utils/deepLink";

// Built like tools/chatlens_links.py does (base URL kept byte for byte, IDs in the
// hash), independently of ChatLens' own buildDeepLinkUrl
export const pythonStyleUrl = (baseUrl: string, { conversationId, messageId }: DeepLinkTarget) =>
  `${baseUrl}#conversationId=${encodeURIComponent(conversationId)}&messageId=${encodeURIComponent(messageId ?? "")}`;

/**
 * A synthetic report.html. Links use the markup of finding_links_html() (its tests pin
 * it): a named target and no rel="noopener"/"noreferrer". `target` overrides that,
 * e.g. "_blank" for a link that opens a new tab each time, like report.md links.
 */
export function reportHtml(baseUrl: string, links: { target: DeepLinkTarget; tab?: string }[]) {
  const items = links.map(({ target, tab = "chatlens" }) => {
    const href = pythonStyleUrl(baseUrl, target).replaceAll("&", "&amp;");
    return `<li><a class="chatlens-link" href="${href}" target="${tab}">View in ChatLens</a></li>`;
  });
  return `<!doctype html><meta charset="utf-8"><title>Synthetic report</title><ul>${items.join("")}</ul>`;
}

export const linkedMessage = (page: Page, messageId: string | null) =>
  page.locator(`[data-deeplink-target][data-message-id="${messageId}"]`);
export const uploadInput = (page: Page) => page.locator('input[type="file"][accept]');
export const beforeHash = (url: string) => url.split("#")[0];

// Survives only as long as the tab is never reloaded
export const markTab = (page: Page) =>
  page.evaluate(() => ((window as Window & { e2eMarker?: string }).e2eMarker = "not reloaded"));
export const readMark = (page: Page) =>
  page.evaluate(() => (window as Window & { e2eMarker?: string }).e2eMarker);

/**
 * Uploads an export folder through the folder picker. Playwright's folder upload to
 * Firefox sometimes never returns although the page got the files and has already shown
 * the export (about 1 run in 6, in CI and locally), so this goes on as soon as the page
 * shows a conversation, without waiting for the upload call to return.
 */
export async function uploadFolder(page: Page, folder: string) {
  const upload = page.locator('input[type="file"][webkitdirectory]').setInputFiles(folder);
  // A call left hanging fails when the page closes: that's expected, not a test failure
  upload.catch(() => {});
  await Promise.race([upload, page.locator("[data-conversation-id]").first().waitFor()]);
}

/**
 * Whether two elements' boxes on screen overlap. Both are measured in the same instant,
 * so a list that is still scrolling can't put one of them somewhere else in between.
 */
export async function overlaps(a: Locator, b: Locator): Promise<boolean> {
  const other = await b.elementHandle();
  if (!other) throw new Error("An element isn't in the page");
  return a.evaluate((element, second) => {
    const x = element.getBoundingClientRect();
    const y = second.getBoundingClientRect();
    if (!x.width || !x.height || !y.width || !y.height) throw new Error("An element has no box");
    return x.left < y.right && y.left < x.right && x.top < y.bottom && y.top < x.bottom;
  }, other);
}

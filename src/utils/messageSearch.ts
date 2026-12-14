import type { ProcessedMessage } from "../types/messages";
import { decodeXmlEntities } from "./xmlEntities";

const MARK_OPEN = '<mark style="background-color: rgba(255, 255, 0, 0.4); padding: 2px 0;">';
/** A word with a tooltip that says what it stands for: `<abbr title="Label: value">`. */
const ABBR = /<abbr title="([^"]*)">([\s\S]*?)<\/abbr>/g;

/**
 * What a tooltip holds besides its label: of "Name in the call record: Some Name", the
 * name. It is part of the archive although it isn't on screen, so it is searchable.
 */
function tooltipValue(title: string): string {
  const cut = title.indexOf(": ");
  return cut < 0 ? title : title.slice(cut + 2);
}

/**
 * Strips HTML tags and returns plain text for searching.
 */
function stripHtmlForSearch(html: string): string {
  if (!html) return "";

  const tempDiv =
    typeof document !== "undefined" ? document.createElement("div") : null;
  if (!tempDiv) {
    return html.replace(/<[^>]*>/g, "");
  }

  tempDiv.innerHTML = html;
  const text = tempDiv.textContent || tempDiv.innerText || "";
  const tooltips = [...tempDiv.querySelectorAll("abbr[title]")].map((abbr) =>
    tooltipValue(abbr.getAttribute("title") ?? ""),
  );
  return tooltips.length ? [text, ...tooltips].join("\n") : text;
}

/**
 * Checks if a message matches the search query.
 * Searches in content, display name and the text of the message it quotes (which is on
 * screen in the reply, and may be the only copy when the quoted message isn't exported).
 */
function messageMatchesSearch(
  message: ProcessedMessage,
  query: string,
): boolean {
  if (!query.trim()) return true;

  const searchQuery = query.toLowerCase().trim();
  const contentText = stripHtmlForSearch(message.content).toLowerCase();
  const displayNameText = (message.displayName || "").toLowerCase();
  const quoteText = (message.quote?.text || "").toLowerCase();

  return (
    contentText.includes(searchQuery) ||
    displayNameText.includes(searchQuery) ||
    quoteText.includes(searchQuery)
  );
}

/**
 * Filters messages based on search query.
 */
export function filterMessages(
  messages: ProcessedMessage[],
  query: string,
): ProcessedMessage[] {
  if (!query.trim()) return messages;

  return messages.filter((message) => messageMatchesSearch(message, query));
}

/**
 * Highlights search matches in HTML content.
 * Returns HTML with highlighted matches wrapped in a mark tag.
 * Uses a simple approach that works for most cases but may not handle
 * all edge cases with complex nested HTML.
 */
export function highlightSearchMatch(html: string, query: string): string {
  if (!query.trim() || !html) return html;
  return highlightTooltipMatches(highlightVisibleMatches(html, query), query);
}

/**
 * A word whose tooltip matches the search is highlighted whole: the match itself is in
 * the tooltip, which can't be marked.
 */
function highlightTooltipMatches(html: string, query: string): string {
  const searchQuery = query.trim().toLowerCase();
  return html.replace(ABBR, (whole, title: string, shown: string) => {
    if (shown.includes("<mark")) return whole;
    if (!tooltipValue(decodeXmlEntities(title)).toLowerCase().includes(searchQuery)) return whole;
    return `<abbr title="${title}">${MARK_OPEN}${shown}</mark></abbr>`;
  });
}

function highlightVisibleMatches(html: string, query: string): string {

  const searchQuery = query.trim();
  const escapedQuery = searchQuery.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const regex = new RegExp(`(${escapedQuery})`, "gi");

  // If the content is plain text (no HTML tags), simple replacement works
  if (!/<[^>]+>/.test(html)) {
    return html.replace(
      regex,
      '<mark style="background-color: rgba(255, 255, 0, 0.4); padding: 2px 0;">$1</mark>',
    );
  }

  // For HTML content, we need to be more careful
  // We'll use a simple approach: replace text nodes while avoiding tags
  // This works by finding text that's not inside HTML tags
  let lastIndex = 0;
  const parts: string[] = [];
  let inTag = false;

  // Simple state machine to track if we're inside a tag
  for (let i = 0; i < html.length; i++) {
    if (html[i] === "<") {
      if (lastIndex < i) {
        // Process text before the tag
        const textBefore = html.substring(lastIndex, i);
        const highlighted = textBefore.replace(
          regex,
          '<mark style="background-color: rgba(255, 255, 0, 0.4); padding: 2px 0;">$1</mark>',
        );
        parts.push(highlighted);
      }
      inTag = true;
      lastIndex = i;
    } else if (html[i] === ">" && inTag) {
      // End of tag, include the tag as-is
      parts.push(html.substring(lastIndex, i + 1));
      lastIndex = i + 1;
      inTag = false;
    }
  }

  // Process any remaining text after the last tag
  if (lastIndex < html.length) {
    const textAfter = html.substring(lastIndex);
    const highlighted = textAfter.replace(
      regex,
      '<mark style="background-color: rgba(255, 255, 0, 0.4); padding: 2px 0;">$1</mark>',
    );
    parts.push(highlighted);
  }

  return parts.join("");
}

/** Whether plain text contains the search query (never, for an empty query). */
export function textMatchesSearch(text: string | undefined, query: string | undefined): boolean {
  const searchQuery = query?.trim().toLowerCase();
  return !!searchQuery && !!text && text.toLowerCase().includes(searchQuery);
}

/**
 * Plain text cut into the parts that match the search query and the parts between them,
 * for highlighting text that is rendered as text (such as a quote), never as HTML.
 */
export function splitSearchMatches(
  text: string,
  query: string,
): { text: string; match: boolean }[] {
  const searchQuery = query.trim();
  if (!searchQuery || !text) return [{ text, match: false }];

  const escapedQuery = searchQuery.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const parts: { text: string; match: boolean }[] = [];
  let from = 0;
  for (const found of text.matchAll(new RegExp(escapedQuery, "gi"))) {
    if (found.index > from) parts.push({ text: text.slice(from, found.index), match: false });
    parts.push({ text: found[0], match: true });
    from = found.index + found[0].length;
  }
  if (from < text.length) parts.push({ text: text.slice(from), match: false });
  return parts;
}

/**
 * Finds all message indices that match the search query.
 */
export function findMatchingMessageIndices(
  messages: ProcessedMessage[],
  query: string,
): number[] {
  if (!query.trim()) return [];

  const indices: number[] = [];
  for (let i = 0; i < messages.length; i++) {
    if (messageMatchesSearch(messages[i], query)) {
      indices.push(i);
    }
  }

  return indices;
}


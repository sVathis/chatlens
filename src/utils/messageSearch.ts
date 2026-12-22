import type { ProcessedMessage } from "../types/messages";

const MARK_STYLE = "background-color: rgba(255, 255, 0, 0.4); padding: 2px 0;";

/**
 * What a tooltip (`<abbr title="Label: value">`) holds besides its label: of
 * "Name in the call record: Some Name", the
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
 * A message's earlier wordings are searched too: they are a click away, on "Edited".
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
  if (message.edits?.some((edit) => edit.text.toLowerCase().includes(searchQuery))) return true;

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
 * Highlights search matches in HTML content: the HTML again, with each match wrapped in
 * a mark tag.
 *
 * Matches are looked for in the text as it reads, node by node, never in the HTML as it
 * is written: "&" is found in "Smith &amp; Jones" as one character, and a tag's name or
 * an attribute is never matched or cut. A match that runs across a tag (half of it in
 * bold, say) isn't highlighted. A word whose tooltip matches (see tooltipValue) is
 * highlighted whole: the match itself is in the tooltip, which can't be marked.
 */
export function highlightSearchMatch(html: string, query: string): string {
  if (!query.trim() || !html || typeof document === "undefined") return html;

  // A template's content is inert: nothing in it loads or runs while it is here
  const template = document.createElement("template");
  template.innerHTML = html;
  const mark = (text: string) => {
    const element = document.createElement("mark");
    element.setAttribute("style", MARK_STYLE);
    element.textContent = text;
    return element;
  };

  const walker = document.createTreeWalker(template.content, NodeFilter.SHOW_TEXT);
  const textNodes: Text[] = [];
  while (walker.nextNode()) textNodes.push(walker.currentNode as Text);
  let changed = false;
  for (const node of textNodes) {
    const parts = splitSearchMatches(node.data, query);
    if (!parts.some((part) => part.match)) continue;
    node.replaceWith(...parts.map((part) => (part.match ? mark(part.text) : part.text)));
    changed = true;
  }

  const searchQuery = query.trim().toLowerCase();
  for (const abbr of template.content.querySelectorAll("abbr[title]")) {
    if (abbr.querySelector("mark")) continue;
    if (!tooltipValue(abbr.getAttribute("title") ?? "").toLowerCase().includes(searchQuery)) continue;
    const whole = mark("");
    whole.append(...abbr.childNodes);
    abbr.append(whole);
    changed = true;
  }

  // Untouched, it is returned as it came, not as the browser would write it again
  return changed ? template.innerHTML : html;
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


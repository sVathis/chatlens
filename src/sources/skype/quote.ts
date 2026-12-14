import { parseSkypeEmoji } from "./skypeEmoji";

/**
 * A reply in Skype quotes the message it answers at the start of its content:
 *
 *   <quote author="live:x" authorname="Name" timestamp="1684942000" conversation="…"
 *          messageid="1684942000123" cuid="…">
 *     <legacyquote>[1684942000] Name: </legacyquote>the quoted text
 *     <legacyquote>\n\n&lt;&lt;&lt; </legacyquote>
 *   </quote>the reply
 *
 * The <legacyquote> parts are for clients that don't know <quote>: they aren't shown.
 */
export interface SkypeQuote {
  /** The quoted text, as plain text. */
  text: string;
  /** The quoted person's name, else their ID. */
  author?: string;
  /** ISO time of the quoted message. */
  timestamp?: string;
  /** The quoted message's ID, as the export gives it. */
  messageId?: string;
}

const QUOTE_PATTERN = /<quote\b([^>]*)>([\s\S]*?)<\/quote>/i;
const QUOTE_PATTERN_ALL = /<quote\b([^>]*)>([\s\S]*?)<\/quote>/gi;
const LEGACY_PATTERN = /<legacyquote\b[^>]*>[\s\S]*?<\/legacyquote>/gi;

/** HTML as the text it shows. The document made here is never rendered and runs nothing. */
function toPlainText(html: string): string {
  const withBreaks = parseSkypeEmoji(html).replace(/<br\s*\/?>/gi, "\n");
  return new DOMParser().parseFromString(withBreaks, "text/html").body.textContent ?? "";
}

function attribute(attributes: string, name: string): string | undefined {
  const match = new RegExp(`\\b${name}="([^"]*)"`, "i").exec(attributes);
  return match ? toPlainText(match[1]).trim() || undefined : undefined;
}

/** A Skype quote time (seconds, sometimes milliseconds, since 1970) as an ISO time. */
function quoteTime(value: string | undefined): string | undefined {
  if (!value || !/^\d{9,13}$/.test(value)) return undefined;
  const number = Number(value);
  return new Date(value.length > 10 ? number : number * 1000).toISOString();
}

/** Skype content without the parts of quotes that aren't shown (for previews and the like). */
export function stripLegacyQuotes(content: string): string {
  return content.replace(LEGACY_PATTERN, "");
}

/**
 * Takes the quote off the front of a message's content. `rest` is the content left to
 * show as the message: the reply, with any further quotes reduced to their text.
 */
export function extractQuote(content: string): { quote?: SkypeQuote; rest: string } {
  if (!content || !content.includes("<quote")) return { rest: content };

  const match = QUOTE_PATTERN.exec(content);
  // Only a quote that opens the message is its "reply to"; one in the middle stays text
  if (!match || content.slice(0, match.index).trim() !== "") {
    return { rest: stripLegacyQuotes(content).replace(QUOTE_PATTERN_ALL, "$2") };
  }

  const [whole, attributes, inner] = match;
  const text = toPlainText(stripLegacyQuotes(inner)).trim();
  const after = stripLegacyQuotes(content.slice(match.index + whole.length))
    .replace(QUOTE_PATTERN_ALL, "$2")
    .replace(/^\s+/, "");
  if (!text) return { rest: after };

  const quote: SkypeQuote = { text };
  const author = attribute(attributes, "authorname") ?? attribute(attributes, "author");
  if (author) quote.author = author;
  const timestamp = quoteTime(attribute(attributes, "timestamp"));
  if (timestamp) quote.timestamp = timestamp;
  const messageId = attribute(attributes, "messageid");
  if (messageId) quote.messageId = messageId;
  return { quote, rest: after };
}

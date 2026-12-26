import { htmlToText } from "../../utils/plainText";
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
 * A quoted message can itself be a reply, so quotes can be nested.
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
  /** The conversation the quoted message is in, as the quoting client named it. */
  conversationId?: string;
}

const QUOTE_TAG = /<quote\b([^>]*)>|<\/quote\s*>/gi;
const LEGACY_PATTERN = /<legacyquote\b[^>]*>[\s\S]*?<\/legacyquote>/gi;

interface QuoteElement {
  start: number;
  /** Just after its closing tag. */
  end: number;
  attributes: string;
  inner: string;
}

/**
 * The outermost <quote> elements of some content, matched by depth so that a nested
 * quote's closing tag doesn't end the one around it. Null when the tags don't balance:
 * nothing can then be said about which text belongs to whom.
 */
function topLevelQuotes(content: string): QuoteElement[] | null {
  const found: QuoteElement[] = [];
  let depth = 0;
  let open: { start: number; innerStart: number; attributes: string } | null = null;
  QUOTE_TAG.lastIndex = 0;
  for (let tag = QUOTE_TAG.exec(content); tag; tag = QUOTE_TAG.exec(content)) {
    const closing = tag[0][1] === "/";
    if (!closing) {
      if (depth === 0) {
        open = { start: tag.index, innerStart: tag.index + tag[0].length, attributes: tag[1] ?? "" };
      }
      depth++;
    } else {
      if (depth === 0 || !open) return null;
      depth--;
      if (depth === 0) {
        found.push({
          start: open.start,
          end: tag.index + tag[0].length,
          attributes: open.attributes,
          inner: content.slice(open.innerStart, tag.index),
        });
        open = null;
      }
    }
  }
  return depth === 0 ? found : null;
}

/** Content with its quote tags removed and their text left in place. */
function flattenQuotes(content: string): string {
  return content.replace(QUOTE_TAG, "");
}

/** Content without its quote elements, text and all (null when the tags don't balance). */
function withoutQuotes(content: string): string | null {
  const quotes = topLevelQuotes(content);
  if (!quotes) return null;
  let result = "";
  let from = 0;
  for (const quote of quotes) {
    result += content.slice(from, quote.start);
    from = quote.end;
  }
  return result + content.slice(from);
}

/** HTML as the text it shows. The document made here is never rendered and runs nothing. */
function toPlainText(html: string): string {
  const withBreaks = parseSkypeEmoji(html).replace(/<br\s*\/?>/gi, "\n");
  // Where there is no DOM (the server, reading messages for its search index)
  if (typeof DOMParser === "undefined") return htmlToText(withBreaks).text;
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

/** What a quoted photo or file is called: its name, since its markup has no text of its own. */
function attachmentLabel(inner: string): string | undefined {
  if (!/<URIObject\b/i.test(inner)) return undefined;
  const name = /<OriginalName v="([^"]+)"/i.exec(inner)?.[1];
  return `\u{1F4CE} ${name ? toPlainText(name) : "Attachment"}`;
}

/** Skype content without the parts of quotes that aren't shown (for previews and the like). */
export function stripLegacyQuotes(content: string): string {
  return content.replace(LEGACY_PATTERN, "");
}

/**
 * Takes the quote off the front of a message's content. `rest` is the content left to
 * show as the message: the reply, with any further quotes reduced to their text.
 *
 * The quote's text is the quoted message's own words: when that message was itself a
 * reply, the quote nested in it is someone else's words and is left out.
 */
export function extractQuote(content: string): { quote?: SkypeQuote; rest: string } {
  if (!content || !/<\/?quote\b/i.test(content)) return { rest: content };

  const shown = stripLegacyQuotes(content);
  const quotes = topLevelQuotes(shown);
  const first = quotes?.[0];
  // Only a quote that opens the message is its "reply to"; one in the middle, or tags
  // that don't balance, stay text
  if (!first || shown.slice(0, first.start).trim() !== "") {
    return { rest: flattenQuotes(shown) };
  }

  const rest = flattenQuotes(shown.slice(first.end)).replace(/^\s+/, "");
  const own = withoutQuotes(first.inner);
  const text = own === null ? "" : (attachmentLabel(own) ?? toPlainText(own).trim());
  if (!text) return { rest };

  const quote: SkypeQuote = { text };
  const author = attribute(first.attributes, "authorname") ?? attribute(first.attributes, "author");
  if (author) quote.author = author;
  const timestamp = quoteTime(attribute(first.attributes, "timestamp"));
  if (timestamp) quote.timestamp = timestamp;
  const messageId = attribute(first.attributes, "messageid");
  if (messageId) quote.messageId = messageId;
  const conversationId = attribute(first.attributes, "conversation");
  if (conversationId) quote.conversationId = conversationId;
  return { quote, rest };
}

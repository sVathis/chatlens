import { decodeXmlEntities } from "./xmlEntities";

/**
 * Reading message HTML as text where there is no DOM to ask (the server, which keeps a
 * search index of what messages say). Nothing made here is ever rendered: it is only
 * searched and quoted as text, so this doesn't have to be a sanitizer, and isn't one.
 */

// What is not text at all, contents included
const NOT_TEXT = /<!--[\s\S]*?-->|<(script|style)\b[\s\S]*?<\/\1\s*>/gi;
// A line ends where the page would start a new one
const LINE_END = /<br\s*\/?>|<\/(?:p|div|li|blockquote|tr|h[1-6])\s*>/gi;
// A tag proper: "<" followed by a name, with quoted attribute values read whole
const TAG = /<\/?[a-z](?:"[^"]*"|'[^']*'|[^'">])*>/gi;
// A tooltip (see tooltipValue in messageSearch.ts): `<abbr title="Label: value">`
const TOOLTIP = /<abbr\b[^>]*?\btitle="([^"]*)"/gi;

const decode = (text: string) => decodeXmlEntities(text.replace(/&nbsp;/gi, " "));

/**
 * The text a piece of message HTML shows, and the values of its tooltips, which are part
 * of the archive although they aren't on screen (a call record's own name for someone).
 */
export function htmlToText(html: string): { text: string; tooltips: string[] } {
  if (!html) return { text: "", tooltips: [] };
  const kept = html.replace(NOT_TEXT, "");

  const tooltips: string[] = [];
  for (const [, title] of kept.matchAll(TOOLTIP)) {
    const whole = decode(title);
    const cut = whole.indexOf(": ");
    const value = (cut < 0 ? whole : whole.slice(cut + 2)).trim();
    if (value) tooltips.push(value);
  }

  const text = decode(kept.replace(LINE_END, "\n").replace(TAG, ""))
    .replace(/[ \t\u00a0]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { text, tooltips };
}

// Folding a character is asked for every character of every message: remembered once seen
const folded = new Map<string, string>();

/** One character as a search compares it (see foldForSearch). */
function foldCharacter(character: string): string {
  const code = character.charCodeAt(0);
  if (character.length === 1 && code < 128) {
    return code >= 65 && code <= 90 ? String.fromCharCode(code + 32) : character;
  }
  let result = folded.get(character);
  if (result === undefined) {
    result = character
      .toLowerCase()
      .normalize("NFD")
      .replace(/\p{M}/gu, "")
      // A sigma is one letter wherever it stands in its word
      .replace(/ς/g, "σ");
    folded.set(character, result);
  }
  return result;
}

/**
 * Text as a search compares it: without upper and lower case and without accents, so
 * "ΑΥΤΟΚΙΝΗΤΟ", "αυτοκινητο" and "αυτοκίνητο" are one word, as are "cafe" and "café".
 * Worked out a character at a time, so a place in the folded text can be traced back to
 * its place in the text (see foldWithOffsets).
 */
export function foldForSearch(text: string): string {
  let result = "";
  for (const character of text) result += foldCharacter(character);
  return result;
}

/**
 * The folded text, and for each of its characters (UTF-16 units) where in `text` the
 * character it came from starts. One more entry, the text's own length, closes the list.
 */
export function foldWithOffsets(text: string): { folded: string; offsets: number[] } {
  let result = "";
  const offsets: number[] = [];
  let at = 0;
  for (const character of text) {
    const piece = foldCharacter(character);
    for (let i = 0; i < piece.length; i++) offsets.push(at);
    result += piece;
    at += character.length;
  }
  offsets.push(text.length);
  return { folded: result, offsets };
}

const ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

/** Plain text made safe to put into HTML. */
export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => ESCAPES[char]);
}

const URL_PATTERN = /https?:\/\/[^\s<>"]+/gi;
// What ends a sentence rather than an address: "see https://example.com/a." / "(https://…)",
// or closes Viber formatting around it: "*https://example.com*"
const TRAILING = /[.,;:!?)\]}'"*~`]+$/;

/** A web address in message text: where it starts and ends. */
interface LinkRange {
  start: number;
  end: number;
}

function findLinks(text: string): LinkRange[] {
  const links: LinkRange[] = [];
  for (const match of text.matchAll(URL_PATTERN)) {
    const start = match.index ?? 0;
    let url = match[0].replace(TRAILING, "");
    // "_https://example.com_": the underscore closes italics around the address. Only then,
    // as an address may well end in one
    if (text[start - 1] === "_") url = url.replace(/_+$/, "").replace(TRAILING, "");
    // "https://" alone (or with only punctuation after it) is not an address
    if (url.length <= "https://".length) continue;
    links.push({ start, end: start + url.length });
  }
  return links;
}

/**
 * Message text as Viber shows it: plain text, links, and Viber's formatting (see
 * parseViberText).
 */
export type ViberSpan =
  | { kind: "text"; text: string }
  | { kind: "link"; url: string }
  | { kind: "bold" | "italic" | "strike" | "mono"; children: ViberSpan[] };

/** Viber's formatting markers. Monospace is three backticks, handled on its own. */
const MARKERS: Record<string, "bold" | "italic" | "strike"> = {
  "*": "bold",
  _: "italic",
  "~": "strike",
};
const MONO = "`";
// A letter or digit in any script: a marker beside one is part of a word, not formatting
const WORD = /[\p{L}\p{N}\p{M}]/u;
const SPACE = /\s/u;
const isWord = (char: string | undefined) => char !== undefined && WORD.test(char);
const isSpace = (char: string | undefined) => char !== undefined && SPACE.test(char);

/** Where a run of the same character starting at `at` ends. */
function runEnd(text: string, at: number): number {
  let end = at + 1;
  while (text[end] === text[at]) end++;
  return end;
}

/** The first of the sorted positions that is `from` or after, or -1. */
function firstFrom(positions: number[], from: number): number {
  let low = 0;
  let high = positions.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (positions[middle] < from) low = middle + 1;
    else high = middle;
  }
  return low < positions.length ? positions[low] : -1;
}

interface Scan {
  text: string;
  /** Where each link starting at a position ends */
  linkEnds: Map<number, number>;
  /** Positions where a marker could close formatting, by marker ("*", "**", "```"…) */
  closers: Map<string, number[]>;
  /** The line each position is on */
  lines: Int32Array;
}

function scanText(text: string): Scan {
  const links = findLinks(text);
  const linkEnds = new Map(links.map((link) => [link.start, link.end]));
  const lines = new Int32Array(text.length + 1);
  for (let at = 0, line = 0; at <= text.length; at++) {
    lines[at] = line;
    if (text[at] === "\n") line++;
  }

  // A closing marker comes right after text (not after a space) and isn't followed by
  // a letter or digit: "*Viber* bots" closes, "*Viber*bots" doesn't
  const closers = new Map<string, number[]>();
  for (let at = 0; at < text.length; ) {
    const linkEnd = linkEnds.get(at);
    if (linkEnd !== undefined) {
      at = linkEnd;
      continue;
    }
    const char = text[at];
    if (!(char in MARKERS) && char !== MONO) {
      at++;
      continue;
    }
    const end = runEnd(text, at);
    const length = end - at;
    const fits = char === MONO ? length === 3 : length <= 2;
    const before = text[at - 1];
    if (fits && before !== undefined && (char === MONO || !isSpace(before)) && !isWord(text[end])) {
      const marker = char.repeat(length);
      const positions = closers.get(marker);
      if (positions) positions.push(at);
      else closers.set(marker, [at]);
    }
    at = end;
  }
  return { text, linkEnds, closers, lines };
}

/** Formatting that opens at `at` and closes before `to`, if any: the span and where it ends. */
function formattingAt(
  scan: Scan,
  at: number,
  to: number,
  open: string,
): { span: ViberSpan; end: number } | undefined {
  const { text } = scan;
  const char = text[at];
  const kind = char === MONO ? "mono" : MARKERS[char];
  if (!kind || open.includes(char) || text[at - 1] === char || isWord(text[at - 1])) return undefined;

  const end = runEnd(text, at);
  const length = end - at;
  if (char === MONO ? length !== 3 : length > 2) return undefined;
  // "* not bold*": an opening marker comes right before text
  if (end >= to || (kind !== "mono" && isSpace(text[end]))) return undefined;

  const close = firstFrom(scan.closers.get(text.slice(at, end)) ?? [], end + 1);
  if (close < 0 || close + length > to) return undefined;
  // Monospace may run over lines; the others close on the line they open on
  if (kind !== "mono" && scan.lines[close] !== scan.lines[at]) return undefined;

  const children: ViberSpan[] =
    kind === "mono"
      ? [{ kind: "text", text: text.slice(end, close) }]
      : parseRange(scan, end, close, open + char);
  return { span: { kind, children }, end: close + length };
}

function parseRange(scan: Scan, from: number, to: number, open: string): ViberSpan[] {
  const spans: ViberSpan[] = [];
  let plain = from;
  const flush = (end: number) => {
    if (end > plain) spans.push({ kind: "text", text: scan.text.slice(plain, end) });
  };

  for (let at = from; at < to; ) {
    const linkEnd = scan.linkEnds.get(at);
    if (linkEnd !== undefined && linkEnd <= to) {
      flush(at);
      spans.push({ kind: "link", url: scan.text.slice(at, linkEnd) });
      at = plain = linkEnd;
      continue;
    }
    const found = formattingAt(scan, at, to, open);
    if (found) {
      flush(at);
      spans.push(found.span);
      at = plain = found.end;
      continue;
    }
    at++;
  }
  flush(to);
  return spans;
}

/**
 * Message text cut into what Viber shows: plain text, web addresses, and Viber's
 * formatting, which is `*bold*`, `_italic_`, `~strikethrough~` and ```` ```monospace``` ````.
 *
 * As in Viber, a marker formats only when it is placed like one: the opening marker
 * touches the text after it and isn't part of a word ("2*3", "snake_case"), the closing
 * one touches the text before it and isn't followed by a letter or digit ("*Viber*bots"
 * stays as typed). Punctuation and quote marks may sit outside them: «*so*». A doubled
 * marker (`**bold**`, `__italic__`, `~~struck~~`) formats like a single one. Bold,
 * italic and strikethrough stay on one line and can be combined (`*_both_*`); monospace
 * may span lines and keeps everything in it as typed. Markers inside a web address
 * are part of the address. A marker that doesn't pair stays as typed.
 */
export function parseViberText(text: string): ViberSpan[] {
  return parseRange(scanText(text), 0, text.length, "");
}

const TAGS = { bold: "strong", italic: "em", strike: "s", mono: "code" } as const;

function spansToHtml(spans: ViberSpan[]): string {
  return spans
    .map((span) => {
      if (span.kind === "text") return escapeHtml(span.text);
      if (span.kind === "link") {
        const safe = escapeHtml(span.url);
        return `<a href="${safe}" target="_blank" rel="noopener noreferrer">${safe}</a>`;
      }
      const tag = TAGS[span.kind];
      return `<${tag}>${spansToHtml(span.children)}</${tag}>`;
    })
    .join("");
}

function spansToText(spans: ViberSpan[]): string {
  return spans
    .map((span) =>
      span.kind === "text" ? span.text : span.kind === "link" ? span.url : spansToText(span.children),
    )
    .join("");
}

/**
 * Message text as HTML: escaped, with web addresses made into links, Viber's formatting
 * shown (see parseViberText) and line breaks kept. Spaces and tabs are kept exactly as
 * exported (the message style is pre-wrap), including trailing ones; only the line breaks
 * at the very end are dropped, so a message ending in a newline doesn't get an empty line
 * under it.
 */
export function textToHtml(text: string): string {
  const body = text.replace(/(?:\r?\n)+$/, "");
  return spansToHtml(parseViberText(body)).replace(/\r?\n/g, "<br>");
}

/**
 * Message text without the markers of Viber's formatting, for where it is shown as plain
 * text: quotes, the Edited history and the conversation list. "*so*" is "so"; a marker
 * that formats nothing stays.
 */
export function plainViberText(text: string): string {
  return spansToText(parseViberText(text));
}

/** An epoch-millisecond time as ISO text, or "" when it is not a usable time. */
export function isoTime(ms: number): string {
  const date = new Date(ms);
  return Number.isNaN(date.getTime()) ? "" : date.toISOString();
}

/** Plain text on one line, cut to `max` characters, for a list preview. */
export function oneLine(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? flat.slice(0, max) : flat;
}

/** A duration as m:ss (h:mm:ss from an hour), or "" when it is not a usable number. */
export function formatDuration(ms: number | undefined): string {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return "";
  const total = Math.round(ms / 1000);
  const seconds = String(total % 60).padStart(2, "0");
  const minutes = Math.floor(total / 60) % 60;
  const hours = Math.floor(total / 3600);
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${seconds}`
    : `${minutes}:${seconds}`;
}

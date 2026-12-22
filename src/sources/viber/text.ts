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
// What ends a sentence rather than an address: "see https://example.com/a." / "(https://…)"
const TRAILING_PUNCTUATION = /[.,;:!?)\]}'"]+$/;

/** A web address in message text: where it starts and ends. */
interface LinkRange {
  start: number;
  end: number;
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

/**
 * Whether the run of markers from `at` to `end` is placed to open formatting: right before
 * text (monospace may be followed by a space or line break), and not part of a word.
 */
function isOpener(text: string, at: number, end: number): boolean {
  const char = text[at];
  return (
    text[at - 1] !== char &&
    !isWord(text[at - 1]) &&
    end < text.length &&
    (char === MONO || !isSpace(text[end]))
  );
}

/**
 * Whether the run of markers from `at` to `end` is placed to close formatting: right after
 * text (not after a space, except for monospace) and not followed by a letter or digit:
 * "*Viber* bots" closes, "*Viber*bots" doesn't.
 */
function isCloser(text: string, at: number, end: number): boolean {
  const before = text[at - 1];
  return before !== undefined && (text[at] === MONO || !isSpace(before)) && !isWord(text[end]);
}

/** Whether a run of `length` markers of `char` can be a marker at all ("*", "**", "```"). */
const fits = (char: string, length: number) => (char === MONO ? length === 3 : length <= 2);

/**
 * The formatting markers open at a point of the text, read the way parseViberText reads
 * them, for telling a marker that closes formatting around a web address
 * ("*https://example.com*", "_see https://example.com/page_") from one that is part of
 * the address ("https://example.com/x_"). It reads the text once, in order.
 */
class OpenMarkers {
  /** The open marker of each character: "*", "__", "```"… */
  private readonly open = new Map<string, string>();
  private at = 0;
  /** Where monospace could close, in order: a "```" that opens nothing before it is text */
  private readonly monoClosers: number[] = [];

  constructor(private readonly text: string) {
    for (let at = text.indexOf(MONO.repeat(3)); at >= 0; ) {
      const end = runEnd(text, at);
      if (fits(MONO, end - at) && isCloser(text, at, end)) this.monoClosers.push(at);
      at = text.indexOf(MONO.repeat(3), end);
    }
  }

  /** Reads the text on to `to`. */
  readTo(to: number): void {
    const { text, open } = this;
    while (this.at < to) {
      const at = this.at;
      const char = text[at];
      if (char === "\n") {
        // Bold, italic and strikethrough end on their line
        for (const marker of [...open.keys()]) if (marker !== MONO) open.delete(marker);
        this.at++;
        continue;
      }
      if (!(char in MARKERS) && char !== MONO) {
        this.at++;
        continue;
      }
      const end = runEnd(text, at);
      this.at = end;
      if (!fits(char, end - at)) continue;
      // What is in monospace is shown as typed
      if (char !== MONO && open.has(MONO)) continue;
      const opened = open.get(char);
      if (opened !== undefined) {
        if (opened.length === end - at && isCloser(text, at, end)) open.delete(char);
      } else if (isOpener(text, at, end)) {
        // "Use ``` for code": monospace that never closes is text, as parseViberText shows
        // it, so it doesn't keep the markers after it from closing anything
        if (char === MONO && firstFrom(this.monoClosers, end + 1) < 0) continue;
        open.set(char, text.slice(at, end));
      }
    }
  }

  /** Goes past a part of the text that holds no formatting (a web address). */
  skipTo(to: number): void {
    this.at = Math.max(this.at, to);
  }

  /** Whether `marker` ("*", "__"…) is open, so that it would close formatting here. */
  closes(marker: string): boolean {
    return this.open.get(marker[0]) === marker;
  }
}

/**
 * The web addresses in message text. Punctuation at the end of one ends the sentence, not
 * the address; a formatting marker at its end is the address's own ("https://example.com/x_")
 * unless it closes formatting opened before it ("_see https://example.com/page_").
 */
function findLinks(text: string): LinkRange[] {
  const links: LinkRange[] = [];
  const open = new OpenMarkers(text);
  for (const match of text.matchAll(URL_PATTERN)) {
    const start = match.index ?? 0;
    open.readTo(start);
    let url = match[0];
    for (let before = ""; before !== url; ) {
      before = url;
      url = url.replace(TRAILING_PUNCTUATION, "");
      const last = url[url.length - 1];
      if (!(last in MARKERS) && last !== MONO) continue;
      let runStart = url.length - 1;
      while (url[runStart - 1] === last) runStart--;
      if (open.closes(url.slice(runStart))) url = url.slice(0, runStart);
    }
    // "https://" alone (or with only punctuation after it) is not an address
    if (url.length <= "https://".length) continue;
    links.push({ start, end: start + url.length });
    open.skipTo(start + url.length);
  }
  return links;
}

interface Scan {
  text: string;
  /** Where each link starting at a position ends */
  linkEnds: Map<number, number>;
  /** Positions where a marker could close formatting, by marker ("*", "**", "```"…) */
  closers: Map<string, number[]>;
  /** Positions where monospace could open */
  monoOpeners: number[];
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

  const closers = new Map<string, number[]>();
  const monoOpeners: number[] = [];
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
    if (fits(char, end - at)) {
      if (isCloser(text, at, end)) {
        const marker = text.slice(at, end);
        const positions = closers.get(marker);
        if (positions) positions.push(at);
        else closers.set(marker, [at]);
      }
      if (char === MONO && isOpener(text, at, end)) monoOpeners.push(at);
    }
    at = end;
  }
  return { text, linkEnds, closers, monoOpeners, lines };
}

/**
 * Where monospace that opens from `from` on, before `close`, and closes after it ends, or
 * -1: a marker at `close` is then inside the monospace, so it is text, as typed.
 */
function monoAcross(scan: Scan, from: number, close: number): number {
  const monoClosers = scan.closers.get(MONO.repeat(3)) ?? [];
  let opener = firstFrom(scan.monoOpeners, from);
  while (opener >= 0 && opener < close) {
    const shut = firstFrom(monoClosers, opener + 4);
    if (shut < 0) return -1;
    if (shut > close) return shut + 3;
    opener = firstFrom(scan.monoOpeners, shut + 3);
  }
  return -1;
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

  const closers = scan.closers.get(text.slice(at, end)) ?? [];
  let close = firstFrom(closers, end + 1);
  // A marker inside monospace is text, so it closes nothing: "*see ```x* y``` now*" is bold
  // up to the last star
  for (let from = end; kind !== "mono" && close >= 0; ) {
    const after = monoAcross(scan, from, close);
    if (after < 0) break;
    close = firstFrom(closers, after);
    from = after;
  }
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

/** Text and spacing of the Skype look, shared by its message and date rows. */

export const SKYPE_FONT =
  "'Segoe UI', 'Segoe UI Web (West European)', system-ui, -apple-system, Roboto, 'Helvetica Neue', Arial, sans-serif";
/** Names, times and dates. */
export const SKYPE_META_COLOR = "light-dark(#8a8d91, #a0a3a8)";
export const SKYPE_AVATAR_SIZE = 42;
export const SKYPE_AVATAR_GAP = 12;
/** Where other people's bubbles start: the row's padding, then the avatar column. */
export const SKYPE_CONTENT_INSET = 16 + SKYPE_AVATAR_SIZE + SKYPE_AVATAR_GAP;

const TIME = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", hour12: true });
const WEEKDAY = new Intl.DateTimeFormat("en-GB", { weekday: "long" });
const MONTH = new Intl.DateTimeFormat("en-GB", { month: "long" });

/** The time as Skype shows it above a message: "12:48 PM". */
export function formatSkypeTime(timestamp: string): string {
  const date = new Date(timestamp);
  return Number.isNaN(date.getTime()) ? "" : TIME.format(date);
}

const FULL = new Intl.DateTimeFormat("en-GB", {
  weekday: "long",
  day: "numeric",
  month: "long",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit",
  second: "2-digit",
  hour12: true,
});

/** A message's full date and time, to the second, for its tooltip. */
export function formatSkypeFullTime(timestamp: string): string {
  const date = new Date(timestamp);
  return Number.isNaN(date.getTime()) ? "" : FULL.format(date);
}

const DAY = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric" });

/**
 * When a quoted message was sent, under its quote. Skype writes it relative to now
 * ("Yesterday at 6:26 PM"), which means nothing in an archive, so it is relative to the
 * reply instead: the time alone on the reply's own day, "Yesterday at" the day before,
 * else the date.
 */
export function formatSkypeQuoteTime(quoted: string, reply: string): string {
  const date = new Date(quoted);
  if (Number.isNaN(date.getTime())) return "";
  const time = TIME.format(date);
  const replyDate = new Date(reply);
  if (Number.isNaN(replyDate.getTime())) return `${DAY.format(date)}, ${time}`;
  const dayOf = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((dayOf(replyDate) - dayOf(date)) / 86_400_000);
  if (days === 0) return time;
  if (days === 1) return `Yesterday at ${time}`;
  return `${DAY.format(date)}, ${time}`;
}

/** A day as Skype writes it above its messages: "Wednesday, 24 May, 2023". */
export function formatSkypeDay(timestamp: string): string | null {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return null;
  return `${WEEKDAY.format(date)}, ${date.getDate()} ${MONTH.format(date)}, ${date.getFullYear()}`;
}

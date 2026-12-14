/** Text and spacing of the Skype look, shared by its message and date rows. */

export const SKYPE_FONT =
  "'Segoe UI', 'Segoe UI Web (West European)', system-ui, -apple-system, Roboto, 'Helvetica Neue', Arial, sans-serif";
/** Names, times and dates. */
export const SKYPE_META_COLOR = "light-dark(#8a8d91, #a0a3a8)";
export const SKYPE_AVATAR_SIZE = 42;
export const SKYPE_AVATAR_GAP = 12;
/** Where other people's bubbles start: the row's padding, then the avatar column. */
export const SKYPE_CONTENT_INSET = 16 + SKYPE_AVATAR_SIZE + SKYPE_AVATAR_GAP;

// To the second: the times are kept as a record of when each message was sent
const TIME = new Intl.DateTimeFormat("en-US", {
  hour: "numeric",
  minute: "2-digit",
  second: "2-digit",
  hour12: true,
});
const WEEKDAY = new Intl.DateTimeFormat("en-GB", { weekday: "long" });
const MONTH = new Intl.DateTimeFormat("en-GB", { month: "long" });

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
 * The date and time shown with a message: "24 May 2023, 12:48:05 PM". Skype shows the time
 * alone, with the date on a line further up the chat; an archive is read and screenshot
 * a few messages at a time, so every message carries its own date.
 */
export function formatSkypeDateTime(timestamp: string): string {
  const date = new Date(timestamp);
  return Number.isNaN(date.getTime()) ? "" : `${DAY.format(date)}, ${TIME.format(date)}`;
}

/** A day as Skype writes it above its messages: "Wednesday, 24 May, 2023". */
export function formatSkypeDay(timestamp: string): string | null {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return null;
  return `${WEEKDAY.format(date)}, ${date.getDate()} ${MONTH.format(date)}, ${date.getFullYear()}`;
}

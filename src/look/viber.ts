/** Text, sizes and colours of the Viber look beyond its Look, shared by its components. */

export const VIBER_FONT =
  "'Segoe UI', 'Segoe UI Web (West European)', system-ui, -apple-system, Roboto, 'Helvetica Neue', Arial, sans-serif";
/** Times, the edited note and phone numbers (over 4.5:1 on both bubbles, in both schemes). */
export const VIBER_META_COLOR = "light-dark(#5f6570, #b4b9c0)";
/** A quote inside the owner's bubble and inside someone else's. */
export const VIBER_QUOTE_OWN = "light-dark(#cce3f9, #335d87)";
export const VIBER_QUOTE_OTHER = "light-dark(#f0eff4, #3a3a40)";
/**
 * A call: Viber's own grey bubble and darker badge, and its red ones for a missed call,
 * with white text. The light colours are measured from Viber for desktop, so a call looks
 * here as it does there, low contrast of white on its grey included.
 */
export const VIBER_CALL_PILL = "light-dark(#bebdbd, #3a3a40)";
export const VIBER_CALL_ICON = "light-dark(#7e7e7e, #55555c)";
export const VIBER_MISSED_CALL_PILL = "light-dark(#f38c91, #7d343a)";
export const VIBER_MISSED_CALL_ICON = "light-dark(#e32d42, #c42a3c)";

/**
 * The icons in the chat header: Viber's dark grey outlines, and its purple for the (i).
 * Both are over 3:1 on the header's white and on its dark-scheme grey.
 */
export const VIBER_HEADER_ICON = "light-dark(#4a4a4f, #c9c9cf)";
export const VIBER_HEADER_INFO = "light-dark(#7360f2, #b1a6ff)";
/** Viber draws them about 26px high with a thin line. */
export const VIBER_HEADER_ICON_SIZE = 26;
export const VIBER_HEADER_ICON_STROKE = 1.5;

// To the second: the times are kept as a record of when each message was sent
const TIME = new Intl.DateTimeFormat("en-US", {
  hour: "numeric",
  minute: "2-digit",
  second: "2-digit",
  hour12: true,
});
const CLOCK = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", hour12: true });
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

const DAY = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric" });

/**
 * The date and time in a bubble: "24 May 2023, 2:37:05 PM". Viber shows the time alone, with
 * the date in a pill further up the chat; an archive is read and screenshot a few
 * messages at a time, so every message carries its own date.
 */
export function formatViberDateTime(timestamp: string): string {
  const date = new Date(timestamp);
  return Number.isNaN(date.getTime()) ? "" : `${DAY.format(date)}, ${TIME.format(date)}`;
}

/**
 * The time in a call bubble, as Viber writes it: "9:53 PM". The day is in the pill above,
 * and the full date and time, to the second, in the bubble's tooltip.
 */
export function formatViberClock(timestamp: string): string {
  const date = new Date(timestamp);
  return Number.isNaN(date.getTime()) ? "" : CLOCK.format(date);
}

/** A message's full date and time, to the second, for its tooltip. */
export function formatViberFullTime(timestamp: string): string {
  const date = new Date(timestamp);
  return Number.isNaN(date.getTime()) ? "" : FULL.format(date);
}

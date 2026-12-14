import type { MantineColorsTuple } from "@mantine/core";
import type { SourceId } from "../model/chat";
import { useExportData } from "../store/messageStore";

/**
 * How a source's conversations look: the colours and the few layout choices that differ
 * between chat apps. Components read these instead of hard-coding colours, so a source
 * gets its own look without its own copy of every component. Colours are CSS values and
 * may use `light-dark()`, so each look covers the light and the dark scheme.
 */
export interface Look {
  id: "default" | "viber" | "skype";
  /** Selection, focus and links. */
  accent: string;
  /** The conversation background behind the bubbles. */
  chatBackground: string;
  ownBubble: string;
  ownText: string;
  otherBubble: string;
  otherText: string;
  /** Behind a photo, video or file the owner / someone else sent (a Mantine colour or CSS). */
  mediaOwn: string;
  mediaOther: string;
  /** Text and spinners on `mediaOwn`: a file link, a missing file, loading. */
  mediaOwnText: string;
  /** Text on `mediaOther`: a missing file's name (a Mantine colour or CSS). */
  mediaOtherText: string;
  /** A file link on `mediaOther`. */
  mediaOtherLink: string;
  /** The bar at the left of a quote. */
  quoteBar: string;
  /** The selected row in the conversation list. */
  selectedRow: string;
  bubbleRadius: number;
  /** Initials avatars beside other people's messages in group chats. */
  groupAvatars: boolean;
  /** Time inside the bubble (clock time only) instead of under it. */
  timeInBubble: boolean;
  /** Dates as a rounded pill instead of a line across the page. */
  datePill: boolean;
  /** Voice messages with a play button and progress bar instead of the browser's player. */
  voicePlayer: boolean;
  /** Replaces the app's blue as Mantine's primary colour, when set. */
  palette?: MantineColorsTuple;
}

export const defaultLook: Look = {
  id: "default",
  accent: "#0078d4",
  chatBackground: "light-dark(var(--mantine-color-gray-0), var(--mantine-color-dark-8))",
  ownBubble: "#0078d4",
  ownText: "white",
  otherBubble: "light-dark(var(--mantine-color-gray-2), var(--mantine-color-dark-5))",
  otherText: "light-dark(var(--mantine-color-gray-9), var(--mantine-color-gray-0))",
  mediaOwn: "#0078d4",
  mediaOther: "dark.5",
  mediaOwnText: "white",
  mediaOtherText: "dimmed",
  mediaOtherLink: "var(--mantine-color-blue-4)",
  quoteBar: "currentColor",
  selectedRow: "light-dark(var(--mantine-color-blue-0), var(--mantine-color-dark-6))",
  bubbleRadius: 8,
  groupAvatars: false,
  timeInBubble: false,
  datePill: false,
  voicePlayer: false,
};

/** Viber's purple, in ten shades for Mantine (index 6 is the brand colour #7360F2). */
const VIBER_PALETTE: MantineColorsTuple = [
  "#f3f1ff",
  "#e4e0ff",
  "#cbc3fb",
  "#b0a5f8",
  "#9788f5",
  "#8474f3",
  "#7360f2",
  "#6451d9",
  "#5745bf",
  "#4a39a6",
];

const viberBubble = "light-dark(#e6e1ff, #5d4fcf)";

export const viberLook: Look = {
  id: "viber",
  accent: "#7360f2",
  chatBackground: "light-dark(#f4f2fc, #1c1b24)",
  ownBubble: viberBubble,
  ownText: "light-dark(#1f1a45, #ffffff)",
  otherBubble: "light-dark(#ffffff, #2e2d3a)",
  otherText: "light-dark(#1f1a45, #f1effb)",
  mediaOwn: viberBubble,
  mediaOther: "light-dark(#ffffff, #2e2d3a)",
  mediaOwnText: "white",
  mediaOtherText: "dimmed",
  mediaOtherLink: "var(--mantine-color-blue-4)",
  quoteBar: "#7360f2",
  selectedRow: "light-dark(#ece8ff, #2e2d3a)",
  bubbleRadius: 18,
  groupAvatars: true,
  timeInBubble: true,
  datePill: true,
  voicePlayer: true,
  palette: VIBER_PALETTE,
};

/** Skype's cyan, in ten shades for Mantine (index 6 is close to the app's #00aff0). */
const SKYPE_PALETTE: MantineColorsTuple = [
  "#e3f8ff",
  "#cdeefd",
  "#9ddbf7",
  "#69c8f2",
  "#40b8ee",
  "#25aeec",
  "#00a3e6",
  "#0090cd",
  "#0080b8",
  "#006fa3",
];

const skypeOwnBubble = "light-dark(#d4f8ff, #0c4a5e)";
const skypeOtherBubble = "light-dark(#f1f1f1, #2d2d2d)";

/**
 * Skype for desktop's look (version 8, the last one): white background, flat grey bubbles
 * for other people with their picture, name and time above, light cyan bubbles for the
 * owner with the time above, and the date as a line across the page.
 */
export const skypeLook: Look = {
  id: "skype",
  accent: "#00a3e6",
  chatBackground: "light-dark(#ffffff, #1b1b1b)",
  ownBubble: skypeOwnBubble,
  ownText: "light-dark(#1b1b1b, #f1f1f1)",
  otherBubble: skypeOtherBubble,
  otherText: "light-dark(#1b1b1b, #f1f1f1)",
  mediaOwn: skypeOwnBubble,
  mediaOther: skypeOtherBubble,
  // The owner's bubble is light cyan in the light scheme, where white wouldn't show
  mediaOwnText: "light-dark(#1b1b1b, #f1f1f1)",
  // Mantine's dimmed grey and light blue are under 3:1 on the grey bubble; these are
  // over 5:1 on it in both schemes
  mediaOtherText: "light-dark(#4d5054, #c2c5ca)",
  mediaOtherLink: "light-dark(#0067a3, #5cc8f7)",
  quoteBar: "#00a3e6",
  selectedRow: "light-dark(#e3f6fd, #2d2d2d)",
  bubbleRadius: 12,
  groupAvatars: false,
  timeInBubble: false,
  datePill: false,
  voicePlayer: false,
  palette: SKYPE_PALETTE,
};

const LOOKS: Record<SourceId, Look> = { skype: skypeLook, viber: viberLook };

export function getLook(source: SourceId | undefined): Look {
  return (source && LOOKS[source]) || defaultLook;
}

/** The look of the loaded export's source (Skype's while nothing is loaded). */
export function useLook(): Look {
  return getLook(useExportData()?.source);
}

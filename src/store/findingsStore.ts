import { create } from "zustand";
import { MEMORY_ARCHIVE_PREFIX, getArchiveStore, type Finding } from "../storage";

/**
 * The Findings screen, and the marks on messages that have a finding.
 *
 * The marks have one switch for the whole app, kept in this browser. Off means off: no
 * mark is drawn, nothing about findings is asked of the server for a conversation, and
 * the messages look exactly as their app shows them.
 *
 * Whose messages' findings are shown is one choice for both, kept in this browser too: the
 * screen lists those, and only their messages are marked.
 */

/** Where the switch is kept between visits. */
export const MARKS_SETTING = "chatlens:finding-marks";

function readSetting(): boolean {
  try {
    return window.localStorage.getItem(MARKS_SETTING) !== "off";
  } catch {
    // No storage (private mode, a test): on, as when nothing was ever chosen
    return true;
  }
}

/** Whose messages' findings are shown: anyone's, other people's only, or the owner's own only. */
export type Whose = "all" | "mine" | "others";

/** Where that choice is kept between visits. */
export const WHOSE_SETTING = "chatlens:findings-whose";

function readWhose(): Whose {
  try {
    const kept = window.localStorage.getItem(WHOSE_SETTING);
    return kept === "mine" || kept === "others" ? kept : "all";
  } catch {
    return "all";
  }
}

/** Whether a message's findings are among those chosen to be shown. */
export function showsFindingsOf(whose: Whose, isOwner: boolean): boolean {
  return whose === "all" || (whose === "mine") === isOwner;
}

/** One conversation's findings, by the ID of the message they are about. */
export type FindingMarks = Record<string, Finding[]>;

interface FindingsState {
  /** Whether the Findings screen is open. What it shows is read anew each time it opens. */
  screenOpen: boolean;
  openScreen: () => void;
  closeScreen: () => void;

  /** Whether messages that have a finding are marked in the conversation view. */
  marksOn: boolean;
  setMarksOn: (on: boolean) => void;
  /** Whose messages' findings the screen lists and the conversation view marks. */
  whose: Whose;
  setWhose: (whose: Whose) => void;
  /** The findings of the conversation last asked for (`marksKey` says which), once read. */
  marks: FindingMarks | null;
  marksKey: string | null;
  /** Reads a conversation's findings, unless they are the ones already held. */
  loadMarks: (archiveId: string, conversationId: string, revision: number) => Promise<void>;
  /** Lets go of what was read, so it is read again (the server's findings changed). */
  forgetMarks: () => void;
}

/** Counts the readings, so an answer for a conversation since left is dropped. */
let reading = 0;

export const useFindingsStore = create<FindingsState>((set, get) => ({
  screenOpen: false,
  openScreen: () => set({ screenOpen: true }),
  closeScreen: () => set({ screenOpen: false }),

  marksOn: readSetting(),
  setMarksOn: (on) => {
    try {
      window.localStorage.setItem(MARKS_SETTING, on ? "on" : "off");
    } catch {
      // Not kept, then: it still holds for this visit
    }
    reading++;
    // Nothing of them is kept while they are off
    set(on ? { marksOn: true } : { marksOn: false, marks: null, marksKey: null });
  },
  whose: readWhose(),
  setWhose: (whose) => {
    try {
      window.localStorage.setItem(WHOSE_SETTING, whose);
    } catch {
      // Not kept, then: it still holds for this visit
    }
    set({ whose });
  },
  marks: null,
  marksKey: null,

  loadMarks: async (archiveId, conversationId, revision) => {
    const reader = getArchiveStore().findings;
    // An upload has no findings: they are the server's, about its own archives
    if (!get().marksOn || !reader || archiveId.startsWith(MEMORY_ARCHIVE_PREFIX)) return;
    const key = JSON.stringify([archiveId, conversationId, revision]);
    if (get().marksKey === key) return;
    const ticket = ++reading;
    set({ marks: null, marksKey: key });
    try {
      const marks = await reader.ofConversation(archiveId, conversationId);
      if (ticket === reading) set({ marks });
    } catch (error) {
      // The conversation is shown without marks. It isn't asked for again until another
      // conversation is opened, or the findings are read again
      console.warn("[findings] Couldn't read the conversation's findings:", error);
    }
  },
  forgetMarks: () => {
    reading++;
    set({ marks: null, marksKey: null });
  },
}));

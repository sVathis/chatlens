import { useEffect } from "react";
import { create } from "zustand";
import { MAX_AVATAR_BYTES, SESSION_AVATAR_PREFIX } from "../model/chat";
import { getArchiveStore } from "../storage";

/**
 * Pictures the user chose for people, by their ID in the export (a Skype ID such as
 * "8:live:someone"). Exports don't include profile pictures, so these are the only ones
 * ChatLens has. Where they are kept is the archive store's business (AvatarBackend):
 * without a server, this browser's IndexedDB, which they never leave; with a server
 * library, the server, so that every browser that opens the library shows them.
 */

// Pictures under a session-only key are shown but never stored (see ChatPerson.avatarKey)
const isSessionOnly = (id: string) => id.startsWith(SESSION_AVATAR_PREFIX);

export { MAX_AVATAR_BYTES };

/**
 * What became of a chosen picture: stored in the browser, shown only until the page
 * closes because the browser wouldn't store it, or refused as not a usable image.
 */
export type SavePictureResult = "saved" | "session-only" | "invalid";

interface AvatarState {
  /** Object URLs of the pictures, by person ID. */
  urls: Record<string, string>;
  /** People whose picture is shown but isn't stored, so it goes when the page closes. */
  unsaved: Record<string, true>;
  /** The stored pictures have been read, or are being read. */
  loaded: boolean;
  /** How many times in a row reading them failed. */
  loadFailures: number;
  /** After a failure: the time before which they are not asked for again. */
  retryAt: number;
  /**
   * Reads the stored pictures, once. If that fails it can be asked again (every avatar
   * that appears asks), and is carried out again only after a wait that grows with each
   * failure.
   */
  load: () => Promise<void>;
  setPicture: (id: string, file: Blob) => Promise<SavePictureResult>;
  /**
   * Removes a person's picture. Resolves to false, and keeps showing the picture, when
   * the browser's storage couldn't delete it: it would come back on the next visit.
   */
  removePicture: (id: string) => Promise<boolean>;
}

/** How long to leave it after the first, second, and every later failure to read the pictures. */
export const RETRY_WAITS_MS = [2_000, 10_000, 60_000];

/** Whether the browser can decode the file as an image (when it can tell). */
async function decodes(blob: Blob): Promise<boolean> {
  if (typeof createImageBitmap !== "function") return true;
  try {
    (await createImageBitmap(blob)).close();
    return true;
  } catch {
    return false;
  }
}

// Changes run one after another, whole (checking the file, storing it, showing it), in
// the order they were asked for, so a quick change-then-remove can't end the other way
// round, on screen or in storage
let changes: Promise<unknown> = Promise.resolve();
function inTurn<T>(change: () => Promise<T>): Promise<T> {
  const next = changes.then(change, change);
  changes = next.catch(() => {});
  return next;
}

// Counts the changes made to each person's picture, so loading the stored pictures
// doesn't bring back one that was changed or removed while it was reading
const versions = new Map<string, number>();
const bump = (id: string) => versions.set(id, (versions.get(id) ?? 0) + 1);

function without<T>(record: Record<string, T>, id: string): Record<string, T> {
  const copy = { ...record };
  delete copy[id];
  return copy;
}

export const useAvatarStore = create<AvatarState>((set, get) => ({
  urls: {},
  unsaved: {},
  loaded: false,
  loadFailures: 0,
  retryAt: 0,

  load: async () => {
    // Read once; after a failure, not again before the wait is over
    if (get().loaded || Date.now() < get().retryAt) return;
    set({ loaded: true });
    const before = new Map(versions);
    try {
      const pictures = await getArchiveStore().avatars.readAll();
      const urls: Record<string, string> = {};
      for (const [id, blob] of Object.entries(pictures)) {
        // A picture chosen or removed while loading wins over the stored one
        if ((versions.get(id) ?? 0) === (before.get(id) ?? 0)) {
          urls[id] = URL.createObjectURL(blob);
        }
      }
      set((state) => ({ urls: { ...state.urls, ...urls }, loadFailures: 0, retryAt: 0 }));
    } catch (error) {
      // Not being able to ask (a server that is away for a moment) is not the same as
      // there being no pictures: it is tried again, the next time a picture is wanted,
      // but not at once and less and less often, so a server that is down isn't hammered
      const failures = get().loadFailures + 1;
      const wait = RETRY_WAITS_MS[Math.min(failures, RETRY_WAITS_MS.length) - 1];
      console.warn(`[avatars] Couldn't read the stored pictures; trying again in ${wait / 1000} s at the earliest`, error);
      set({ loaded: false, loadFailures: failures, retryAt: Date.now() + wait });
    }
  },

  setPicture: (id, file) =>
    inTurn(async () => {
      if (!file.type.startsWith("image/") || file.size === 0 || file.size > MAX_AVATAR_BYTES) {
        return "invalid";
      }
      if (!(await decodes(file))) return "invalid";

      bump(id);
      // Stored as a plain Blob so a File's name and path aren't kept
      const blob = new Blob([file], { type: file.type });
      let result: SavePictureResult;
      try {
        result =
          !isSessionOnly(id) && (await getArchiveStore().avatars.put(id, blob))
            ? "saved"
            : "session-only";
      } catch (error) {
        console.warn("[avatars] Couldn't store the picture; it lasts until the page closes", error);
        result = "session-only";
      }
      const previous = get().urls[id];
      set((state) => ({
        urls: { ...state.urls, [id]: URL.createObjectURL(blob) },
        unsaved: result === "saved" ? without(state.unsaved, id) : { ...state.unsaved, [id]: true },
      }));
      if (previous) URL.revokeObjectURL(previous);
      bump(id);
      return result;
    }),

  removePicture: (id) =>
    inTurn(async () => {
      bump(id);
      try {
        if (!isSessionOnly(id)) await getArchiveStore().avatars.remove(id);
      } catch (error) {
        console.warn("[avatars] Couldn't remove the stored picture", error);
        return false;
      } finally {
        bump(id);
      }
      const previous = get().urls[id];
      set((state) => ({ urls: without(state.urls, id), unsaved: without(state.unsaved, id) }));
      if (previous) URL.revokeObjectURL(previous);
      return true;
    }),
}));

/** The object URL of a person's picture, loading the stored pictures on first use. */
export function useAvatarUrl(id: string | undefined): string | undefined {
  const url = useAvatarStore((state) => (id ? state.urls[id] : undefined));
  useEffect(() => {
    void useAvatarStore.getState().load();
  }, []);
  return url;
}

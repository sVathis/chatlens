import { useEffect } from "react";
import { create } from "zustand";
import { SESSION_AVATAR_PREFIX } from "../model/chat";
import { getArchiveStore } from "../storage";

/**
 * Pictures the user chose for people, by their ID in the export (a Skype ID such as
 * "8:live:someone"). Exports don't include profile pictures, so these are the only ones
 * ChatLens has. Where they are kept is the archive store's business (AvatarBackend):
 * without a server, this browser's IndexedDB, which they never leave.
 */

// Pictures under a session-only key are shown but never stored (see ChatPerson.avatarKey)
const isSessionOnly = (id: string) => id.startsWith(SESSION_AVATAR_PREFIX);

/** A profile picture doesn't need more; this keeps a stray huge file out of the database. */
export const MAX_AVATAR_BYTES = 5 * 1024 * 1024;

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
  loaded: boolean;
  load: () => Promise<void>;
  setPicture: (id: string, file: Blob) => Promise<SavePictureResult>;
  /**
   * Removes a person's picture. Resolves to false, and keeps showing the picture, when
   * the browser's storage couldn't delete it: it would come back on the next visit.
   */
  removePicture: (id: string) => Promise<boolean>;
}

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

  load: async () => {
    if (get().loaded) return;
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
      set((state) => ({ urls: { ...state.urls, ...urls } }));
    } catch (error) {
      console.warn("[avatars] Couldn't read the stored pictures", error);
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

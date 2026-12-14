import { useEffect } from "react";
import { create } from "zustand";

/**
 * Pictures the user chose for people, by their ID in the export (a Skype ID such as
 * "8:live:someone"). Exports don't include profile pictures, so these are the only ones
 * ChatLens has. They are kept in this browser's IndexedDB and never leave it.
 */

const DB_NAME = "chatlens-avatars";
const STORE = "avatars";
/** A profile picture doesn't need more; this keeps a stray huge file out of the database. */
export const MAX_AVATAR_BYTES = 5 * 1024 * 1024;

interface AvatarState {
  /** Object URLs of the pictures, by person ID. */
  urls: Record<string, string>;
  loaded: boolean;
  load: () => Promise<void>;
  /** Stores a picture for a person. Resolves to false when the file isn't a usable image. */
  setPicture: (id: string, file: Blob) => Promise<boolean>;
  removePicture: (id: string) => Promise<void>;
}

function openDb(): Promise<IDBDatabase> | null {
  if (typeof indexedDB === "undefined") return null;
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function withStore<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T | undefined> {
  const opening = openDb();
  if (!opening) return undefined;
  const db = await opening;
  try {
    return await new Promise<T>((resolve, reject) => {
      const request = run(db.transaction(STORE, mode).objectStore(STORE));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  } finally {
    db.close();
  }
}

async function readAll(): Promise<Record<string, Blob>> {
  const opening = openDb();
  if (!opening) return {};
  const db = await opening;
  try {
    return await new Promise((resolve, reject) => {
      const result: Record<string, Blob> = {};
      const request = db.transaction(STORE, "readonly").objectStore(STORE).openCursor();
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return resolve(result);
        if (typeof cursor.key === "string" && cursor.value instanceof Blob) {
          result[cursor.key] = cursor.value;
        }
        cursor.continue();
      };
      request.onerror = () => reject(request.error);
    });
  } finally {
    db.close();
  }
}

export const useAvatarStore = create<AvatarState>((set, get) => ({
  urls: {},
  loaded: false,

  load: async () => {
    if (get().loaded) return;
    set({ loaded: true });
    try {
      const pictures = await readAll();
      const urls: Record<string, string> = {};
      for (const [id, blob] of Object.entries(pictures)) urls[id] = URL.createObjectURL(blob);
      // A picture chosen while loading wins over the stored one
      set((state) => ({ urls: { ...urls, ...state.urls } }));
    } catch (error) {
      console.warn("[avatars] Couldn't read the stored pictures", error);
    }
  },

  setPicture: async (id, file) => {
    if (!file.type.startsWith("image/") || file.size === 0 || file.size > MAX_AVATAR_BYTES) {
      return false;
    }
    // Stored as a plain Blob so a File's name and path aren't kept
    const blob = new Blob([file], { type: file.type });
    try {
      await withStore("readwrite", (store) => store.put(blob, id));
    } catch (error) {
      console.warn("[avatars] Couldn't store the picture; it lasts until the page closes", error);
    }
    const previous = get().urls[id];
    set((state) => ({ urls: { ...state.urls, [id]: URL.createObjectURL(blob) } }));
    if (previous) URL.revokeObjectURL(previous);
    return true;
  },

  removePicture: async (id) => {
    try {
      await withStore("readwrite", (store) => store.delete(id));
    } catch (error) {
      console.warn("[avatars] Couldn't remove the stored picture", error);
    }
    const previous = get().urls[id];
    set((state) => {
      const urls = { ...state.urls };
      delete urls[id];
      return { urls };
    });
    if (previous) URL.revokeObjectURL(previous);
  },
}));

/** The object URL of a person's picture, loading the stored pictures on first use. */
export function useAvatarUrl(id: string | undefined): string | undefined {
  const url = useAvatarStore((state) => (id ? state.urls[id] : undefined));
  useEffect(() => {
    void useAvatarStore.getState().load();
  }, []);
  return url;
}

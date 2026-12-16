import type { AvatarBackend } from "./types";

/**
 * Chosen pictures kept in this browser's IndexedDB: they never leave it. Without
 * IndexedDB nothing is stored, and `put` says so.
 */

const DB_NAME = "chatlens-avatars";
const STORE = "avatars";

function openDb(): Promise<IDBDatabase> | null {
  if (typeof indexedDB === "undefined") return null;
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/**
 * Runs one request in its own transaction and resolves once the transaction has
 * committed: a request can succeed and its transaction still abort, which would undo it.
 * Resolves to `null` when this browser has no IndexedDB (nothing is stored).
 */
async function withStore<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<{ result: T } | null> {
  const opening = openDb();
  if (!opening) return null;
  const db = await opening;
  try {
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE, mode);
      const request = run(transaction.objectStore(STORE));
      let result: T;
      request.onsuccess = () => {
        result = request.result;
      };
      transaction.oncomplete = () => resolve({ result });
      transaction.onerror = () => reject(transaction.error ?? request.error);
      transaction.onabort = () =>
        reject(transaction.error ?? new DOMException("Transaction aborted", "AbortError"));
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
      const transaction = db.transaction(STORE, "readonly");
      const request = transaction.objectStore(STORE).openCursor();
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return;
        if (typeof cursor.key === "string" && cursor.value instanceof Blob) {
          result[cursor.key] = cursor.value;
        }
        cursor.continue();
      };
      transaction.oncomplete = () => resolve(result);
      transaction.onerror = () => reject(transaction.error ?? request.error);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally {
    db.close();
  }
}

export const browserAvatars: AvatarBackend = {
  readAll,
  put: async (key, picture) =>
    (await withStore("readwrite", (store) => store.put(picture, key))) !== null,
  remove: async (key) => {
    await withStore("readwrite", (store) => store.delete(key));
  },
};

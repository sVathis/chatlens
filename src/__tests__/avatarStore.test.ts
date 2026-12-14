import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { useAvatarStore } from "../look/avatarStore";

/**
 * A small IndexedDB stand-in: enough of open, put, delete and a cursor for the avatar
 * store, with failures that real browsers produce (a request that succeeds in a
 * transaction that then aborts, a request that fails) and a delay to race operations.
 */
type Outcome = "commit" | "abort-after-success" | "request-error";
interface FakeDb {
  data: Map<string, Blob>;
  put: Outcome;
  delete: Outcome;
  /** How long each write takes, by key (default 0). */
  delays: Map<string, number>;
  /** How long reading everything takes. */
  readDelay: number;
}

function installFakeIndexedDb(): FakeDb {
  const fake: FakeDb = { data: new Map(), put: "commit", delete: "commit", delays: new Map(), readDelay: 0 };
  const later = (fn: () => void, ms = 0) => setTimeout(fn, ms);

  const transaction = () => {
    const tx: Record<string, unknown> & {
      oncomplete?: () => void;
      onerror?: () => void;
      onabort?: () => void;
      error: DOMException | null;
    } = { error: null };

    const write = (kind: "put" | "delete", key: string, apply: () => void) => {
      const request: Record<string, unknown> & {
        onsuccess?: () => void;
        onerror?: () => void;
      } = {};
      const outcome = fake[kind];
      later(() => {
        if (outcome === "request-error") {
          request.error = tx.error = new DOMException("Synthetic failure", "UnknownError");
          request.onerror?.();
          tx.onerror?.();
          return;
        }
        const before = new Map(fake.data);
        apply();
        request.onsuccess?.();
        later(() => {
          if (outcome === "abort-after-success") {
            fake.data = before;
            tx.error = new DOMException("Synthetic abort", "AbortError");
            tx.onabort?.();
          } else {
            tx.oncomplete?.();
          }
        });
      }, fake.delays.get(key) ?? 0);
      return request;
    };

    tx.objectStore = () => ({
      put: (value: Blob, key: string) => write("put", key, () => fake.data.set(key, value)),
      delete: (key: string) => write("delete", key, () => fake.data.delete(key)),
      openCursor: () => {
        const request: Record<string, unknown> & { onsuccess?: () => void } = {};
        const entries = [...fake.data];
        let index = 0;
        const step = () =>
          later(() => {
            if (index < entries.length) {
              const [key, value] = entries[index++];
              request.result = { key, value, continue: step };
              request.onsuccess?.();
            } else {
              request.result = null;
              request.onsuccess?.();
              later(() => tx.oncomplete?.());
            }
          });
        later(step, fake.readDelay);
        return request;
      },
    });
    return tx;
  };

  (globalThis as Record<string, unknown>).indexedDB = {
    open: () => {
      const request: Record<string, unknown> & { onsuccess?: () => void } = {};
      later(() => {
        request.result = { transaction, close: () => {} };
        request.onsuccess?.();
      });
      return request;
    },
  };
  return fake;
}

const initial = useAvatarStore.getState();
const createObjectURL = URL.createObjectURL;
const revokeObjectURL = URL.revokeObjectURL;
let urlCount = 0;
let fake: FakeDb;

const ID = "8:live:.cid.synthetic-other";
const image = (name = "face.png") => new File([`synthetic ${name}`], name, { type: "image/png" });
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

beforeAll(() => {
  URL.createObjectURL = () => `blob:synthetic/${++urlCount}`;
  URL.revokeObjectURL = () => {};
});
afterAll(() => {
  URL.createObjectURL = createObjectURL;
  URL.revokeObjectURL = revokeObjectURL;
});
beforeEach(() => {
  fake = installFakeIndexedDb();
  useAvatarStore.setState({ ...initial, urls: {}, unsaved: {}, loaded: false }, true);
});
afterEach(() => {
  delete (globalThis as Record<string, unknown>).indexedDB;
  delete (globalThis as Record<string, unknown>).createImageBitmap;
});

describe("storing a person's picture", () => {
  it("is saved once the transaction commits", async () => {
    expect(await useAvatarStore.getState().setPicture(ID, image())).toBe("saved");
    expect(fake.data.has(ID)).toBe(true);
    expect(useAvatarStore.getState().urls[ID]).toBeDefined();
    expect(useAvatarStore.getState().unsaved[ID]).toBeUndefined();
  });

  it("isn't reported saved when the transaction aborts after the request succeeded", async () => {
    fake.put = "abort-after-success";
    expect(await useAvatarStore.getState().setPicture(ID, image())).toBe("session-only");
    expect(fake.data.has(ID)).toBe(false);
    // Shown for now, and marked as not saved
    expect(useAvatarStore.getState().urls[ID]).toBeDefined();
    expect(useAvatarStore.getState().unsaved[ID]).toBe(true);
  });

  it("isn't reported saved when the request fails", async () => {
    fake.put = "request-error";
    expect(await useAvatarStore.getState().setPicture(ID, image())).toBe("session-only");
    expect(useAvatarStore.getState().unsaved[ID]).toBe(true);
  });

  it("is only shown, never stored, in a browser without IndexedDB", async () => {
    delete (globalThis as Record<string, unknown>).indexedDB;
    expect(await useAvatarStore.getState().setPicture(ID, image())).toBe("session-only");
  });

  it("refuses a file that isn't an image, even with an image type", async () => {
    (globalThis as Record<string, unknown>).createImageBitmap = () =>
      Promise.reject(new DOMException("Synthetic: can't decode", "InvalidStateError"));
    expect(await useAvatarStore.getState().setPicture(ID, image())).toBe("invalid");
    expect(
      await useAvatarStore.getState().setPicture(ID, new File(["x"], "notes.txt", { type: "text/plain" })),
    ).toBe("invalid");
    expect(fake.data.size).toBe(0);
    expect(useAvatarStore.getState().urls[ID]).toBeUndefined();
  });
});

describe("removing a person's picture", () => {
  it("removes it from the screen once it is deleted from storage", async () => {
    await useAvatarStore.getState().setPicture(ID, image());
    expect(await useAvatarStore.getState().removePicture(ID)).toBe(true);
    expect(fake.data.has(ID)).toBe(false);
    expect(useAvatarStore.getState().urls[ID]).toBeUndefined();
  });

  it("keeps showing it, and says so, when storage couldn't delete it", async () => {
    await useAvatarStore.getState().setPicture(ID, image());
    for (const outcome of ["abort-after-success", "request-error"] as const) {
      fake.delete = outcome;
      expect(await useAvatarStore.getState().removePicture(ID)).toBe(false);
      // Still stored, so still shown: it would come back on the next visit
      expect(fake.data.has(ID)).toBe(true);
      expect(useAvatarStore.getState().urls[ID]).toBeDefined();
    }
  });
});

describe("changes made close together", () => {
  it("end as the last one asked for, on screen and in storage", async () => {
    fake.delays.set(ID, 20);
    const first = useAvatarStore.getState().setPicture(ID, image("first.png"));
    const removal = useAvatarStore.getState().removePicture(ID);
    const second = useAvatarStore.getState().setPicture(ID, image("second.png"));
    expect(await Promise.all([first, removal, second])).toEqual(["saved", true, "saved"]);
    // The two files differ in length (jsdom's Blob can't be read back as text)
    expect(image("second.png").size).not.toBe(image("first.png").size);
    expect(fake.data.get(ID)!.size).toBe(image("second.png").size);
    expect(useAvatarStore.getState().urls[ID]).toBeDefined();

    const replace = useAvatarStore.getState().setPicture(ID, image("third.png"));
    const remove = useAvatarStore.getState().removePicture(ID);
    await Promise.all([replace, remove]);
    expect(fake.data.has(ID)).toBe(false);
    expect(useAvatarStore.getState().urls[ID]).toBeUndefined();
  });

  it("loading the stored pictures doesn't bring back one removed meanwhile", async () => {
    fake.data.set(ID, new Blob(["stored"], { type: "image/png" }));
    fake.data.set("8:live:.cid.synthetic-kept", new Blob(["kept"], { type: "image/png" }));
    fake.readDelay = 20;
    const loading = useAvatarStore.getState().load();
    await sleep(1);
    await useAvatarStore.getState().removePicture(ID);
    await loading;
    expect(useAvatarStore.getState().urls[ID]).toBeUndefined();
    expect(useAvatarStore.getState().urls["8:live:.cid.synthetic-kept"]).toBeDefined();
  });
});

describe("a picture under a session-only key", () => {
  const SESSION_KEY = "session:viber:synthetic:contact:2";

  it("is shown but never stored, and its removal touches no storage", async () => {
    expect(await useAvatarStore.getState().setPicture(SESSION_KEY, image())).toBe("session-only");
    expect(fake.data.has(SESSION_KEY)).toBe(false);
    expect(fake.data.size).toBe(0);
    expect(useAvatarStore.getState().urls[SESSION_KEY]).toBeDefined();
    expect(useAvatarStore.getState().unsaved[SESSION_KEY]).toBe(true);

    // Even when storage would fail, removing it works: there is nothing stored to delete
    fake.delete = "request-error";
    expect(await useAvatarStore.getState().removePicture(SESSION_KEY)).toBe(true);
    expect(useAvatarStore.getState().urls[SESSION_KEY]).toBeUndefined();
  });
});

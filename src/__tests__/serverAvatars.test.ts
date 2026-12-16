import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { RETRY_WAITS_MS, useAvatarStore } from "../look/avatarStore";
import { browserAvatars } from "../storage/browserAvatars";
import { memoryArchives, setArchiveStore } from "../storage";
import { fakeLibrary, type FakeLibrary } from "./fixtures/fakeLibrary";

// Contact pictures with a server library: kept by the server, so that every browser that
// opens the library shows them. The server's own rules are tested with the server
// (server/__tests__/avatars.test.ts); the stand-in here follows the same ones.

const initial = useAvatarStore.getState();
const createObjectURL = URL.createObjectURL;
const revokeObjectURL = URL.revokeObjectURL;
let urlCount = 0;
let fake: FakeLibrary;

const SKYPE_KEY = "8:live:.cid.synthetic-other";
const VIBER_KEY = "viber:tel:+10000000002";
const GROUP_KEY = "19:synthetic.group_01@thread.skype";
const SESSION_KEY = "session:viber:synthetic:contact:2";
const image = (name = "face.png", type = "image/png") => new File([`synthetic ${name}`], name, { type });
const store = () => useAvatarStore.getState();
/** As another browser, or this one after a reload: nothing shown yet, pictures still to be read. */
const openAfresh = () => useAvatarStore.setState({ ...initial, urls: {}, unsaved: {}, loaded: false }, true);
const picturePath = (key: string) => `/api/avatars/picture?key=${encodeURIComponent(key)}`;

beforeAll(() => {
  URL.createObjectURL = () => `blob:synthetic/${++urlCount}`;
  URL.revokeObjectURL = () => {};
});
afterAll(() => {
  URL.createObjectURL = createObjectURL;
  URL.revokeObjectURL = revokeObjectURL;
});
beforeEach(() => {
  fake = fakeLibrary([]);
  setArchiveStore(fake.store);
  openAfresh();
});
afterEach(() => {
  setArchiveStore(memoryArchives);
});

describe("where contact pictures are kept", () => {
  it("is this browser without a server, and the server with one", () => {
    expect(memoryArchives.avatars).toBe(browserAvatars);
    expect(fake.store.avatars).not.toBe(browserAvatars);
  });
});

describe("the server's picture store, as the app asks it", () => {
  it("sends a picture as it is, as the app's own request, under its key", async () => {
    const picture = image();

    expect(await fake.store.avatars.put(VIBER_KEY, picture)).toBe(true);

    expect(fake.changes).toEqual([
      {
        method: "PUT",
        // The key travels whole: its colon and plus sign included
        path: picturePath(VIBER_KEY),
        headers: { Accept: "application/json", "X-ChatLens": "1", "Content-Type": "image/png" },
      },
    ]);
    // The very file that was chosen, not a rewritten one
    expect(fake.pictures.get(VIBER_KEY)).toBe(picture);
  });

  it("removes a picture as the app's own request", async () => {
    await fake.store.avatars.put(SKYPE_KEY, image());

    await fake.store.avatars.remove(SKYPE_KEY);

    expect(fake.changes[1]).toMatchObject({ method: "DELETE", path: picturePath(SKYPE_KEY) });
    expect(fake.changes[1].headers["X-ChatLens"]).toBe("1");
    expect(fake.pictures.size).toBe(0);
  });

  it("reads every picture the server has", async () => {
    await fake.store.avatars.put(SKYPE_KEY, image("a.png"));
    await fake.store.avatars.put(VIBER_KEY, image("b.png"));

    const pictures = await fake.store.avatars.readAll();

    expect(Object.keys(pictures).sort()).toEqual([SKYPE_KEY, VIBER_KEY].sort());
    // Each asked for by its own key
    expect(fake.requests.filter((request) => request.startsWith("/api/avatars/picture")).sort()).toEqual(
      [picturePath(SKYPE_KEY), picturePath(VIBER_KEY), picturePath(SKYPE_KEY), picturePath(VIBER_KEY)].sort(),
    );
    for (const picture of Object.values(pictures)) expect(picture.size).toBeGreaterThan(0);
  });

  it("gives the pictures it can read when one can't be", async () => {
    await fake.store.avatars.put(SKYPE_KEY, image("a.png"));
    await fake.store.avatars.put(VIBER_KEY, image("b.png"));
    // Listed, but gone by the time it is asked for
    const { get } = fake.pictures;
    fake.pictures.get = (key) => (key === SKYPE_KEY ? undefined : get.call(fake.pictures, key));

    expect(Object.keys(await fake.store.avatars.readAll())).toEqual([VIBER_KEY]);
  });

  it("says why the server wouldn't keep a picture, in the server's words", async () => {
    await expect(fake.store.avatars.put(SKYPE_KEY, image("drawing.svg", "image/svg+xml"))).rejects.toThrow(
      /isn't a picture ChatLens can keep/,
    );
    fake.failing = { pattern: /\/avatars/, status: 500 };
    await expect(fake.store.avatars.readAll()).rejects.toThrow(/answered 500/);
  });
});

describe("choosing a picture with a server library", () => {
  it("keeps it on the server, where another browser finds it", async () => {
    expect(await store().setPicture(SKYPE_KEY, image())).toBe("saved");
    expect(store().urls[SKYPE_KEY]).toBeDefined();
    expect(store().unsaved[SKYPE_KEY]).toBeUndefined();
    expect(fake.pictures.has(SKYPE_KEY)).toBe(true);

    openAfresh();
    expect(store().urls[SKYPE_KEY]).toBeUndefined();
    await store().load();

    expect(store().urls[SKYPE_KEY]).toBeDefined();
  });

  it("removes it from the server, for every browser", async () => {
    await store().setPicture(SKYPE_KEY, image());

    expect(await store().removePicture(SKYPE_KEY)).toBe(true);

    expect(fake.pictures.has(SKYPE_KEY)).toBe(false);
    openAfresh();
    await store().load();
    expect(store().urls[SKYPE_KEY]).toBeUndefined();
  });

  it("shows a picture the server wouldn't keep only until the page closes, and says so", async () => {
    const result = await store().setPicture(SKYPE_KEY, image("drawing.svg", "image/svg+xml"));

    expect(result).toBe("session-only");
    expect(store().urls[SKYPE_KEY]).toBeDefined();
    expect(store().unsaved[SKYPE_KEY]).toBe(true);
    expect(fake.pictures.size).toBe(0);
  });

  it("does the same when the server can't be reached", async () => {
    fake.failing = { pattern: /\/avatars/, status: 502 };

    expect(await store().setPicture(SKYPE_KEY, image())).toBe("session-only");
    expect(store().unsaved[SKYPE_KEY]).toBe(true);
  });

  it("keeps showing a picture the server couldn't remove", async () => {
    await store().setPicture(SKYPE_KEY, image());
    fake.failing = { pattern: /\/avatars/, status: 502 };

    expect(await store().removePicture(SKYPE_KEY)).toBe(false);

    expect(store().urls[SKYPE_KEY]).toBeDefined();
    expect(fake.pictures.has(SKYPE_KEY)).toBe(true);
  });

  it("never sends the server a picture under a key that is only good for this page", async () => {
    expect(await store().setPicture(SESSION_KEY, image())).toBe("session-only");
    expect(await store().removePicture(SESSION_KEY)).toBe(true);

    expect(fake.changes).toEqual([]);
    expect(fake.requests.filter((request) => request.includes("session"))).toEqual([]);
  });

  it("puts another browser's new picture in place of the old one", async () => {
    await store().setPicture(SKYPE_KEY, image("old.png"));
    const old = fake.pictures.get(SKYPE_KEY);

    // Another browser changes it
    openAfresh();
    await store().load();
    await store().setPicture(SKYPE_KEY, image("new.png"));

    expect(fake.pictures.get(SKYPE_KEY)).not.toBe(old);
    expect(fake.pictures.size).toBe(1);
    // And the first browser has the new one the next time it loads
    openAfresh();
    await store().load();
    expect(store().urls[SKYPE_KEY]).toBeDefined();
  });
});

describe("reading the server's pictures when something goes wrong", () => {
  const listRequests = () => fake.requests.filter((request) => request === "/api/avatars");

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** Three pictures on the server, and a browser that has yet to read them. */
  async function threeStored() {
    for (const key of [SKYPE_KEY, VIBER_KEY, GROUP_KEY]) await store().setPicture(key, image());
    openAfresh();
  }

  it("shows the others when the request for one picture never gets an answer", async () => {
    await threeStored();
    fake.breaking = { pattern: new RegExp(encodeURIComponent(VIBER_KEY).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")), how: "network" };

    await store().load();

    expect(Object.keys(store().urls).sort()).toEqual([SKYPE_KEY, GROUP_KEY].sort());
    // The list was read: this is not a failure to be tried again
    expect(store()).toMatchObject({ loaded: true, loadFailures: 0 });
  });

  it("shows the others when one picture's answer is cut short", async () => {
    await threeStored();
    fake.breaking = { pattern: /picture\?key=19/, how: "body" };

    await store().load();

    expect(Object.keys(store().urls).sort()).toEqual([SKYPE_KEY, VIBER_KEY].sort());
    expect(store().loaded).toBe(true);
  });

  it("takes a list that couldn't be read for a failure, not for a library without pictures", async () => {
    await threeStored();

    for (const breaking of [
      { pattern: /\/avatars$/, how: "network" as const },
      { pattern: /\/avatars$/, how: "body" as const },
    ]) {
      openAfresh();
      fake.breaking = breaking;
      await store().load();
      expect(store().urls).toEqual({});
      expect(store()).toMatchObject({ loaded: false, loadFailures: 1 });
    }
    openAfresh();
    fake.breaking = null;
    fake.failing = { pattern: /\/avatars$/, status: 500 };
    await store().load();
    expect(store()).toMatchObject({ loaded: false, loadFailures: 1 });

    // A library that truly has none is read, and that is that
    fake.failing = null;
    fake.pictures.clear();
    openAfresh();
    await store().load();
    expect(store()).toMatchObject({ loaded: true, loadFailures: 0, urls: {} });
  });

  it("tries again after a wait, and then shows the pictures", async () => {
    await threeStored();
    fake.breaking = { pattern: /\/avatars$/, how: "network" };
    await store().load();
    expect(listRequests()).toHaveLength(1);

    // The server is back, but it is not asked again straight away
    fake.breaking = null;
    await store().load();
    await store().load();
    expect(listRequests()).toHaveLength(1);
    expect(store().urls).toEqual({});

    vi.advanceTimersByTime(RETRY_WAITS_MS[0]);
    await store().load();

    expect(listRequests()).toHaveLength(2);
    expect(Object.keys(store().urls).sort()).toEqual([SKYPE_KEY, VIBER_KEY, GROUP_KEY].sort());
    expect(store()).toMatchObject({ loaded: true, loadFailures: 0, retryAt: 0 });
    // Read: not asked for again
    await store().load();
    expect(listRequests()).toHaveLength(2);
  });

  it("waits longer each time a server stays away, and never asks more often than that", async () => {
    await threeStored();
    fake.breaking = { pattern: /\/avatars$/, how: "network" };

    await store().load();
    for (const [index, wait] of RETRY_WAITS_MS.entries()) {
      expect(store().loadFailures).toBe(index + 1);
      expect(store().retryAt - Date.now()).toBe(wait);
      // However many avatars come on screen meanwhile
      vi.advanceTimersByTime(wait - 1);
      for (let i = 0; i < 20; i++) await store().load();
      expect(listRequests()).toHaveLength(index + 1);
      vi.advanceTimersByTime(1);
      await store().load();
      expect(listRequests()).toHaveLength(index + 2);
    }
    // From there on, the longest wait
    expect(store().retryAt - Date.now()).toBe(RETRY_WAITS_MS[RETRY_WAITS_MS.length - 1]);
  });

  it("keeps a picture chosen while it couldn't read them, when it finally can", async () => {
    await threeStored();
    fake.breaking = { pattern: /\/avatars$/, how: "network" };
    await store().load();

    // Chosen and removed meanwhile, in this browser
    fake.breaking = null;
    await store().setPicture(SKYPE_KEY, image("newer.png"));
    const chosen = store().urls[SKYPE_KEY];
    await store().removePicture(VIBER_KEY);
    vi.advanceTimersByTime(RETRY_WAITS_MS[0]);
    await store().load();

    // The server's copies are read: the one just chosen is the server's too by now, the
    // removed one is gone, and the third arrives
    expect(Object.keys(store().urls).sort()).toEqual([SKYPE_KEY, GROUP_KEY].sort());
    expect(fake.pictures.has(VIBER_KEY)).toBe(false);
    expect(store().urls[SKYPE_KEY]).toBeDefined();
    expect(chosen).toBeDefined();
  });

  it("doesn't let pictures read late overwrite one changed while they were on their way", async () => {
    await threeStored();
    fake.delayMs = 30;
    vi.useRealTimers();

    const reading = store().load();
    await store().setPicture(SKYPE_KEY, image("chosen-meanwhile.png"));
    const chosen = store().urls[SKYPE_KEY];
    await reading;

    expect(store().urls[SKYPE_KEY]).toBe(chosen);
    expect(Object.keys(store().urls).sort()).toEqual([SKYPE_KEY, VIBER_KEY, GROUP_KEY].sort());
  });

  it("refuses what isn't an image before asking the server anything", async () => {
    expect(await store().setPicture(SKYPE_KEY, new File(["text"], "notes.txt", { type: "text/plain" }))).toBe("invalid");
    expect(fake.requests).toEqual([]);
  });
});

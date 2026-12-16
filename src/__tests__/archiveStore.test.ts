import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useMediaFiles } from "../hooks/useMediaFiles";
import type { MediaFiles, RemoteMediaFile } from "../model/chat";
import { openMediaUrl } from "../sources/mediaFiles";
import { skypeSource } from "../sources/skype";
import { viberSource } from "../sources/viber";
import {
  MEMORY_ARCHIVE_PREFIX,
  MemoryArchiveStore,
  getArchiveStore,
  getStoreForArchive,
  memoryArchives,
  setArchiveStore,
  type ArchiveStore,
} from "../storage";
import { useMessageStore } from "../store/messageStore";
import {
  CONVERSATION_ID,
  GROUP_CONVERSATION_ID,
  OWNER_ID,
  createSyntheticExport,
} from "./fixtures/syntheticExport";

const COUNT = 50;
const EMPTY_ID = "8:live:.cid.synthetic-empty";

describe("the in-memory archive store", () => {
  it("lists an uploaded export as an archive", async () => {
    const archives = new MemoryArchiveStore();
    expect(await archives.listArchives()).toEqual([]);

    const { chatExport } = createSyntheticExport(COUNT);
    const added = archives.add(chatExport);

    expect(added).toEqual({
      id: added.id,
      source: "skype",
      ownerId: OWNER_ID,
      exportedAt: chatExport.exportedAt,
    });
    expect(await archives.listArchives()).toEqual([added]);
  });

  it("gives each upload its own archive, even the same export twice", () => {
    const archives = new MemoryArchiveStore();
    const { chatExport } = createSyntheticExport(COUNT);
    expect(archives.add(chatExport).id).not.toBe(archives.add(chatExport).id);
  });

  it("lists every conversation without its messages, in the export's order", async () => {
    const archives = new MemoryArchiveStore();
    const { chatExport } = createSyntheticExport(COUNT);
    const { id } = archives.add(chatExport);

    const { conversations: listed, archive } = await archives.openArchive(id);

    expect(archive.id).toBe(id);
    expect(listed.map((c) => c.id)).toEqual(chatExport.conversations.map((c) => c.id));
    for (const [index, summary] of listed.entries()) {
      const conversation = chatExport.conversations[index];
      expect(summary).not.toHaveProperty("messages");
      expect(summary).not.toHaveProperty("reactions");
      expect(summary.title).toBe(conversation.title);
      expect(summary.lastActivity).toBe(conversation.lastActivity);
      expect(summary.messageCount).toBe(conversation.messages.length);
      expect(summary.preview).toBe(skypeSource.preview(conversation.messages, OWNER_ID));
    }
    // An empty conversation is listed too: a link to it gets its own explanation
    expect(listed.find((c) => c.id === EMPTY_ID)).toMatchObject({ messageCount: 0, preview: "" });
  });

  it("hands back a conversation's own messages, newest first", async () => {
    const archives = new MemoryArchiveStore();
    const { chatExport } = createSyntheticExport(COUNT);
    const { id } = archives.add(chatExport);

    const { messages, reactions } = await archives.loadConversation(id, CONVERSATION_ID);

    // The same objects: message and conversation IDs are what deep links point at
    expect(messages).toBe(chatExport.conversations.find((c) => c.id === CONVERSATION_ID)!.messages);
    expect(messages).toHaveLength(COUNT);
    expect(reactions).toBeUndefined();
    expect((await archives.loadConversation(id, EMPTY_ID)).messages).toEqual([]);
  });

  it("gives a conversation's reactions with its messages, not with the list", async () => {
    const archives = new MemoryArchiveStore();
    const { chatExport } = createSyntheticExport(COUNT);
    const reactions = { "1600000001000": [{ emoji: "👍", count: 1 }] };
    const { id } = archives.add({
      ...chatExport,
      conversations: chatExport.conversations.map((c) =>
        c.id === CONVERSATION_ID ? { ...c, reactions } : c,
      ),
    });

    expect((await archives.loadConversation(id, CONVERSATION_ID)).reactions).toBe(reactions);
    for (const summary of (await archives.openArchive(id)).conversations) {
      expect(summary).not.toHaveProperty("reactions");
    }
  });

  it("lists the people the export names, or nobody", async () => {
    const archives = new MemoryArchiveStore();
    const { chatExport } = createSyntheticExport(COUNT);
    const people = { [OWNER_ID]: { name: "Synthetic Owner" } };
    const peopleOf = async (id: string) => (await archives.openArchive(id)).people;

    expect(await peopleOf(archives.add({ ...chatExport, people }).id)).toBe(people);
    expect(await peopleOf(archives.add({ ...chatExport, people: undefined }).id)).toEqual({});
  });

  it("finds the archives that have a conversation", async () => {
    const archives = new MemoryArchiveStore();
    const { id } = archives.add(createSyntheticExport(COUNT).chatExport);

    expect((await archives.listArchives({ conversationId: CONVERSATION_ID })).map((a) => a.id)).toEqual([id]);
    expect(await archives.listArchives({ conversationId: "8:nobody" })).toEqual([]);
  });

  it("gives an archive's attachments, and none for a lone JSON file", () => {
    const archives = new MemoryArchiveStore();
    const { chatExport } = createSyntheticExport(COUNT);
    const mediaFiles = new Map([["abc.1.jpg", new File(["x"], "abc.1.jpg")]]);

    expect(archives.media(archives.add({ ...chatExport, mediaFiles }).id)).toBe(mediaFiles);
    expect(archives.media(archives.add(chatExport).id)).toBeUndefined();
    expect(archives.media("memory:unknown")).toBeUndefined();
  });

  it("refuses to read an archive or a conversation it doesn't hold", async () => {
    const archives = new MemoryArchiveStore();
    const { id } = archives.add(createSyntheticExport(COUNT).chatExport);

    await expect(archives.openArchive("memory:unknown")).rejects.toThrow(/not loaded/);
    await expect(archives.loadConversation("memory:unknown", CONVERSATION_ID)).rejects.toThrow(/not loaded/);
    await expect(archives.loadConversation(id, "8:nobody")).rejects.toThrow(/is not in archive/);
  });

  it("forgets a removed export, and only that one", async () => {
    const archives = new MemoryArchiveStore();
    const { chatExport } = createSyntheticExport(COUNT);
    const first = archives.add(chatExport);
    const second = archives.add(chatExport);

    archives.remove(first.id);
    archives.remove("memory:unknown");

    expect(await archives.listArchives()).toEqual([second]);
    await expect(archives.openArchive(first.id)).rejects.toThrow(/not loaded/);
    expect((await archives.loadConversation(second.id, GROUP_CONVERSATION_ID)).messages).toHaveLength(120);
  });
});

describe("a loaded export and the archive store", () => {
  const initialState = useMessageStore.getState();
  const store = () => useMessageStore.getState();

  beforeEach(() => {
    useMessageStore.setState(initialState, true);
  });
  afterEach(() => {
    store().unloadExport();
  });

  it("reads from the in-memory store when there is no server", () => {
    expect(getArchiveStore()).toBe(memoryArchives);
    expect(getArchiveStore().kind).toBe("memory");
  });

  it("holds the loaded export in memory, with its attachments", async () => {
    const { chatExport } = createSyntheticExport(COUNT);
    const mediaFiles = new Map([["abc.1.jpg", new File(["x"], "abc.1.jpg")]]);
    expect(store().archiveId).toBeNull();

    store().setExportData({ ...chatExport, mediaFiles });

    const archiveId = store().archiveId!;
    expect(await memoryArchives.listArchives()).toEqual([
      { id: archiveId, source: "skype", ownerId: OWNER_ID, exportedAt: chatExport.exportedAt },
    ]);
    expect(getArchiveStore().media(archiveId)).toBe(mediaFiles);
  });

  it("holds one export at a time: loading another lets go of the first", async () => {
    const { chatExport } = createSyntheticExport(COUNT);
    store().setExportData(chatExport);
    const first = store().archiveId!;

    store().setExportData(createSyntheticExport(COUNT).chatExport);

    expect(store().archiveId).not.toBe(first);
    expect((await memoryArchives.listArchives()).map((a) => a.id)).toEqual([store().archiveId]);
  });

  it("keeps nothing once the export is unloaded", async () => {
    store().setExportData(createSyntheticExport(COUNT).chatExport);

    store().unloadExport();

    expect(store().archiveId).toBeNull();
    expect(await memoryArchives.listArchives()).toEqual([]);
  });
});

describe("an uploaded export while a server library is the active backend", () => {
  const initialState = useMessageStore.getState();
  const store = () => useMessageStore.getState();
  const SERVER_ARCHIVE = "7";
  const serverFiles: MediaFiles = { has: () => false, get: () => undefined };

  /** A stand-in for the server backend: it holds one archive and none of the uploads. */
  function serverStore() {
    const asked: string[] = [];
    const released: string[] = [];
    const notHere = (archiveId: string) =>
      Promise.reject(new Error(`The server has no archive "${archiveId}".`));
    const backend: ArchiveStore = {
      kind: "server",
      listArchives: async () => [],
      openArchive: notHere,
      loadConversation: notHere,
      release: (archiveId) => {
        released.push(archiveId);
      },
      media: (archiveId) => {
        asked.push(archiveId);
        return archiveId === SERVER_ARCHIVE ? serverFiles : undefined;
      },
      avatars: memoryArchives.avatars,
    };
    return { backend, asked, released };
  }

  /** What useMediaFiles gives a component, for the archive on screen. */
  function mediaOnScreen(): MediaFiles | undefined {
    let seen: MediaFiles | undefined;
    const Probe = () => {
      seen = useMediaFiles();
      return null;
    };
    const host = document.createElement("div");
    const root = createRoot(host);
    flushSync(() => root.render(createElement(Probe)));
    root.unmount();
    return seen;
  }

  beforeEach(() => {
    useMessageStore.setState(initialState, true);
  });
  afterEach(() => {
    store().unloadExport();
    setArchiveStore(memoryArchives);
  });

  it("keeps its attachments: they are asked of the store that holds the upload", () => {
    const { backend, asked } = serverStore();
    setArchiveStore(backend);
    const { chatExport } = createSyntheticExport(COUNT);
    const mediaFiles = new Map([["abc.1.jpg", new File(["x"], "abc.1.jpg")]]);

    store().setExportData({ ...chatExport, mediaFiles });

    const archiveId = store().archiveId!;
    expect(archiveId.startsWith(MEMORY_ARCHIVE_PREFIX)).toBe(true);
    expect(getArchiveStore()).toBe(backend);
    expect(getStoreForArchive(archiveId)).toBe(memoryArchives);
    expect(mediaOnScreen()).toBe(mediaFiles);
    // The upload's ID never reaches the server
    expect(asked).toEqual([]);
  });

  it("can still be read whole, and is let go of as before", async () => {
    const { backend, released } = serverStore();
    setArchiveStore(backend);
    store().setExportData(createSyntheticExport(COUNT).chatExport);
    const archiveId = store().archiveId!;

    const owner = getStoreForArchive(archiveId);
    expect((await owner.loadConversation(archiveId, CONVERSATION_ID)).messages).toHaveLength(COUNT);
    expect((await owner.openArchive(archiveId)).conversations.length).toBe(3);

    store().unloadExport();

    // Still the in-memory store's to answer for, which now has nothing
    expect(getStoreForArchive(archiveId)).toBe(memoryArchives);
    expect(getStoreForArchive(archiveId).media(archiveId)).toBeUndefined();
    // Letting go of an upload is the in-memory store's business too
    expect(released).toEqual([]);
  });

  it("finds an upload by a message it has, not only by a conversation", async () => {
    const { chatExport } = createSyntheticExport(COUNT);
    const archives = new MemoryArchiveStore();
    const { id } = archives.add(chatExport);
    const present = chatExport.conversations.find((c) => c.id === CONVERSATION_ID)!.messages[3].id;

    const having = (messageId: string) =>
      archives.listArchives({ conversationId: CONVERSATION_ID, messageId });
    expect((await having(present)).map((a) => a.id)).toEqual([id]);
    expect(await having("no-such-message")).toEqual([]);
    // A message is only looked for in its own conversation
    expect(await archives.listArchives({ conversationId: "8:nobody", messageId: present })).toEqual([]);
  });

  it("leaves the server's own archives to the server", () => {
    const { backend, asked } = serverStore();
    setArchiveStore(backend);

    expect(getStoreForArchive(SERVER_ARCHIVE)).toBe(backend);
    useMessageStore.setState({ archiveId: SERVER_ARCHIVE });
    expect(mediaOnScreen()).toBe(serverFiles);
    expect(asked).toEqual([SERVER_ARCHIVE]);

    useMessageStore.setState({ archiveId: null });
  });

  it("routes every archive to the in-memory store when there is no server", () => {
    expect(getStoreForArchive(`${MEMORY_ARCHIVE_PREFIX}1`)).toBe(memoryArchives);
    expect(getStoreForArchive(SERVER_ARCHIVE)).toBe(memoryArchives);
  });
});

describe("attachments that are not uploaded files", () => {
  const remote = (url: string, text = ""): RemoteMediaFile => ({ url, text: async () => text });
  const filesOf = (entries: Record<string, RemoteMediaFile>): MediaFiles => ({
    has: (key) => key in entries,
    get: (key) => entries[key],
  });

  it("opens a remote file at its own URL", () => {
    expect(openMediaUrl(remote("/api/media/1/abc.1.jpg"))).toBe("/api/media/1/abc.1.jpg");
  });

  it("opens an uploaded file as an object URL", () => {
    const createObjectURL = URL.createObjectURL;
    URL.createObjectURL = () => "blob:synthetic/1";
    try {
      expect(openMediaUrl(new File(["x"], "abc.1.jpg"))).toBe("blob:synthetic/1");
    } finally {
      URL.createObjectURL = createObjectURL;
    }
  });

  it("lets Skype's adapter read metadata and find the file by key", async () => {
    const files = filesOf({
      "abc.json": remote("/api/media/1/abc.json", JSON.stringify({ filename: "clip.mp4" })),
      "abc.1.mp4": remote("/api/media/1/abc.1.mp4"),
      "abc.2.jpeg": remote("/api/media/1/abc.2.jpeg"),
    });

    expect(await skypeSource.media.getMetadata("abc", files)).toEqual({ filename: "clip.mp4" });
    expect(await skypeSource.media.getType("abc", files)).toBe("video");
    expect(await skypeSource.media.createUrl("abc", files)).toBe("/api/media/1/abc.1.mp4");
    expect(await skypeSource.media.createThumbnailUrl("abc", files)).toBe("/api/media/1/abc.2.jpeg");
    expect(await skypeSource.media.createUrl("missing", files)).toBeNull();
  });

  it("lets Viber's adapter find the file by its path in the export", async () => {
    const path = "media/Alice Example/photo1.jpg";
    const files = filesOf({ [path]: remote("/api/media/2/photo1.jpg") });

    expect(await viberSource.media.getType(path, files)).toBe("image");
    expect(await viberSource.media.createUrl(path, files)).toBe("/api/media/2/photo1.jpg");
    expect(await viberSource.media.createUrl("media/Alice Example/gone.jpg", files)).toBeNull();
  });
});

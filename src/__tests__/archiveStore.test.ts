import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { MediaFiles, RemoteMediaFile } from "../model/chat";
import { openMediaUrl } from "../sources/mediaFiles";
import { skypeSource } from "../sources/skype";
import { viberSource } from "../sources/viber";
import { MemoryArchiveStore, getArchiveStore, memoryArchives } from "../storage";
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

    const listed = await archives.listConversations(id);

    expect(listed.map((c) => c.id)).toEqual(chatExport.conversations.map((c) => c.id));
    for (const [index, summary] of listed.entries()) {
      const conversation = chatExport.conversations[index];
      expect(summary).not.toHaveProperty("messages");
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

    const messages = await archives.loadMessages(id, CONVERSATION_ID);

    // The same objects: message and conversation IDs are what deep links point at
    expect(messages).toBe(chatExport.conversations.find((c) => c.id === CONVERSATION_ID)!.messages);
    expect(messages).toHaveLength(COUNT);
    expect(await archives.loadMessages(id, EMPTY_ID)).toEqual([]);
  });

  it("lists the people the export names, or nobody", async () => {
    const archives = new MemoryArchiveStore();
    const { chatExport } = createSyntheticExport(COUNT);
    const people = { [OWNER_ID]: { name: "Synthetic Owner" } };

    expect(await archives.listPeople(archives.add({ ...chatExport, people }).id)).toBe(people);
    expect(await archives.listPeople(archives.add({ ...chatExport, people: undefined }).id)).toEqual({});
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

    await expect(archives.listConversations("memory:unknown")).rejects.toThrow(/not loaded/);
    await expect(archives.listPeople("memory:unknown")).rejects.toThrow(/not loaded/);
    await expect(archives.loadMessages("memory:unknown", CONVERSATION_ID)).rejects.toThrow(/not loaded/);
    await expect(archives.loadMessages(id, "8:nobody")).rejects.toThrow(/is not in archive/);
  });

  it("forgets a removed export, and only that one", async () => {
    const archives = new MemoryArchiveStore();
    const { chatExport } = createSyntheticExport(COUNT);
    const first = archives.add(chatExport);
    const second = archives.add(chatExport);

    archives.remove(first.id);
    archives.remove("memory:unknown");

    expect(await archives.listArchives()).toEqual([second]);
    await expect(archives.listConversations(first.id)).rejects.toThrow(/not loaded/);
    expect(await archives.loadMessages(second.id, GROUP_CONVERSATION_ID)).toHaveLength(120);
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

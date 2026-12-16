import { describe, expect, it } from "vitest";
import type { ChatConversation } from "../model/chat";
import {
  MAX_MISMATCH_SHARE,
  TIMESTAMP_TOLERANCE_MS,
  checkTimestamps,
  mergeConversation,
} from "../sources/viber/merge";
import type { ViberMsg } from "../sources/viber/types";

// The rules for merging a newer Viber export into an archive, on made-up messages. The
// server's use of them (what is written, what is rolled back) is tested with the server.

const T0 = 1_700_000_000_000;
const message = (id: number, minutes = id, extra: Partial<ViberMsg> = {}): ViberMsg => ({
  id: String(id),
  timestamp: T0 + minutes * 60_000,
  kind: "text",
  from: "viber:2",
  authorName: "Alice Example",
  outgoing: false,
  text: `message ${id}`,
  ...extra,
});
/** Newest first, as conversations hold their messages. */
const list = (...messages: ViberMsg[]) => [...messages].sort((a, b) => b.timestamp - a.timestamp || Number(b.id) - Number(a.id));
const ids = (messages: ViberMsg[]) => messages.map((m) => m.id);
const conversation = (id: string, messages: ViberMsg[]): ChatConversation => ({
  id,
  title: id,
  lastActivity: "",
  messages,
});

describe("checking that two exports number the same messages", () => {
  const existing = (messages: ViberMsg[]) => (id: string) => (id === "viber:10" ? messages : undefined);
  const hundred = Array.from({ length: 100 }, (_, i) => message(i + 1));

  it("counts only the messages both have", () => {
    const check = checkTimestamps(existing(list(message(1), message(2), message(3))), [
      conversation("viber:10", list(message(2), message(3), message(4))),
      conversation("viber:20", list(message(1), message(2))),
    ]);
    expect(check).toEqual({ overlapping: 2, mismatched: 0, safe: true });
  });

  it("is safe with nothing in common: there is nothing to mix up", () => {
    expect(checkTimestamps(existing(list(message(1))), [conversation("viber:10", list(message(2)))])).toEqual({
      overlapping: 0,
      mismatched: 0,
      safe: true,
    });
  });

  it("lets times differ by up to the tolerance, and no further", () => {
    const shifted = (by: number) =>
      checkTimestamps(existing(list(message(1))), [
        conversation("viber:10", [{ ...message(1), timestamp: message(1).timestamp + by }]),
      ]);
    expect(shifted(TIMESTAMP_TOLERANCE_MS).mismatched).toBe(0);
    expect(shifted(-TIMESTAMP_TOLERANCE_MS).mismatched).toBe(0);
    expect(shifted(TIMESTAMP_TOLERANCE_MS + 1)).toMatchObject({ mismatched: 1, safe: false });
  });

  it("refuses when more than the allowed share disagree, and not at exactly that share", () => {
    const withWrong = (count: number) =>
      checkTimestamps(existing(list(...hundred)), [
        conversation(
          "viber:10",
          list(...hundred.map((m, i) => (i < count ? { ...m, timestamp: m.timestamp + 3_600_000 } : m))),
        ),
      ]);
    const allowed = Math.floor(100 * MAX_MISMATCH_SHARE);
    expect(withWrong(allowed)).toMatchObject({ overlapping: 100, mismatched: allowed, safe: true });
    expect(withWrong(allowed + 1)).toMatchObject({ mismatched: allowed + 1, safe: false });
  });

  it("refuses a single disagreement among a few messages", () => {
    const few = hundred.slice(0, 20);
    const check = checkTimestamps(existing(list(...few)), [
      conversation("viber:10", list({ ...few[0], timestamp: few[0].timestamp + 3_600_000 }, ...few.slice(1))),
    ]);
    expect(check).toMatchObject({ overlapping: 20, mismatched: 1, safe: false });
  });
});

describe("merging a conversation", () => {
  it("takes a conversation the archive doesn't have as it is", () => {
    const incoming = list(message(1), message(2));
    const merged = mergeConversation(undefined, { messages: incoming });
    expect(merged.messages).toEqual(incoming);
    expect(merged).toMatchObject({ added: 2, updated: 0, unchanged: 0, missing: [], protectedMedia: [] });
    expect(merged.reactions).toBeUndefined();
  });

  it("adds what is new, keeps what is the same, and takes what changed", () => {
    const old = list(message(1), message(2), message(3));
    const incoming = list(message(1), message(2, 2, { text: "edited", edited: true }), message(3), message(4));

    const merged = mergeConversation({ messages: old }, { messages: incoming });

    expect(ids(merged.messages)).toEqual(["4", "3", "2", "1"]);
    expect(merged).toMatchObject({ added: 1, updated: 1, unchanged: 2, missing: [] });
    expect(merged.messages.find((m) => m.id === "2")).toMatchObject({ text: "edited", edited: true });
  });

  it("keeps a message only the archive has, in its place by time", () => {
    const old = list(message(1), message(2), message(3), message(4), message(5));
    // 1 (the oldest), 3 (in the middle) and 5 (the newest) are gone from the newer export
    const incoming = list(message(2), message(4), message(6));

    const merged = mergeConversation({ messages: old }, { messages: incoming });

    expect(ids(merged.messages)).toEqual(["6", "5", "4", "3", "2", "1"]);
    expect(merged.missing.sort()).toEqual(["1", "3", "5"]);
    expect(merged).toMatchObject({ added: 1, updated: 0, unchanged: 2 });
  });

  it("orders messages of the same millisecond by their numbers", () => {
    const old = list(message(1, 5), message(2, 5), message(3, 5));
    const merged = mergeConversation({ messages: old }, { messages: list(message(1, 5), message(3, 5)) });
    expect(ids(merged.messages)).toEqual(["3", "2", "1"]);
  });

  it("leaves the newer export's own order alone", () => {
    // As the loader hands them over: its order is kept even where times are equal
    const incoming = [message(7, 3), message(9, 3), message(8, 3)];
    const merged = mergeConversation({ messages: list(message(1, 1)) }, { messages: incoming });
    expect(ids(merged.messages)).toEqual(["7", "9", "8", "1"]);
  });

  it("never gives up an original file for a thumbnail, and takes an original over a thumbnail", () => {
    const original = { path: "media/A/photo.jpg", status: "original" as const };
    const thumbnail = { path: "media/A/thumb_photo.jpg", status: "thumbnail" as const };
    const old = list(message(1, 1, { kind: "image", media: original }), message(2, 2, { kind: "image", media: thumbnail }));
    const incoming = list(
      message(1, 1, { kind: "image", media: thumbnail, caption: "now with a caption" }),
      message(2, 2, { kind: "image", media: original }),
    );

    const merged = mergeConversation({ messages: old }, { messages: incoming });

    const [second, first] = merged.messages;
    expect(first.media).toEqual(original);
    expect(first.caption).toBe("now with a caption");
    expect(second.media).toEqual(original);
    expect(merged.protectedMedia).toEqual(["media/A/photo.jpg"]);
    expect(merged).toMatchObject({ updated: 2 });
  });

  it("keeps the file the archive has when the newer export has lost it altogether", () => {
    const original = { path: "media/A/photo.jpg", status: "original" as const };
    const old = list(message(1, 1, { kind: "image", media: original }));
    const merged = mergeConversation(
      { messages: old },
      { messages: list(message(1, 1, { kind: "image", media: { status: "missing", name: "photo.jpg" } })) },
    );
    expect(merged.messages[0].media).toEqual(original);
    expect(merged.unchanged).toBe(1);
  });

  it("protects the media and stickers of the messages it keeps", () => {
    const old = list(
      message(1, 1, { kind: "image", media: { path: "media\\A\\kept.jpg", status: "thumbnail" } }),
      message(2, 2, { kind: "sticker", sticker: { path: "media/stickers/1.png" } }),
      message(3),
    );
    const merged = mergeConversation({ messages: old }, { messages: list(message(3)) });
    // Keys as media is keyed everywhere: forward slashes
    expect(merged.protectedMedia.sort()).toEqual(["media/A/kept.jpg", "media/stickers/1.png"]);
  });

  it("keeps a quote pointing at a message the archive still has, and only then", () => {
    const old = list(
      message(1),
      message(2, 2, { replyTo: { text: "message 1", messageId: "1", author: "Alice Example" } }),
      message(3, 3, { replyTo: { text: "gone for good", messageId: "99" } }),
    );
    // The newer export has lost message 1, so its quotes can't point anywhere
    const incoming = list(
      message(2, 2, { replyTo: { text: "message 1" } }),
      message(3, 3, { replyTo: { text: "gone for good" } }),
    );

    const merged = mergeConversation({ messages: old }, { messages: incoming });

    expect(merged.messages.find((m) => m.id === "2")!.replyTo).toEqual({
      text: "message 1",
      messageId: "1",
      author: "Alice Example",
    });
    expect(merged.messages.find((m) => m.id === "3")!.replyTo).toEqual({ text: "gone for good" });
    expect(merged.unchanged).toBe(1);
  });

  it("takes reactions from the newer export, and keeps those of the messages it keeps", () => {
    const merged = mergeConversation(
      { messages: list(message(1), message(2)), reactions: { "1": [{ emoji: "👍", count: 1 }], "2": [{ emoji: "😂", count: 1 }] } },
      { messages: list(message(2), message(3)), reactions: { "2": [{ emoji: "😂", count: 3 }], "3": [{ emoji: "❤️", count: 1 }] } },
    );
    expect(merged.reactions).toEqual({
      "1": [{ emoji: "👍", count: 1 }],
      "2": [{ emoji: "😂", count: 3 }],
      "3": [{ emoji: "❤️", count: 1 }],
    });
  });

  it("drops a reaction that was taken back, on a message both have", () => {
    const merged = mergeConversation(
      { messages: list(message(1)), reactions: { "1": [{ emoji: "👍", count: 1 }] } },
      { messages: list(message(1)) },
    );
    expect(merged.reactions).toBeUndefined();
  });

  it("counts a message as updated when only its reactions changed", () => {
    const merged = mergeConversation(
      { messages: list(message(1), message(2), message(3)), reactions: { "1": [{ emoji: "👍", count: 1 }], "2": [{ emoji: "😂", count: 1 }] } },
      // 1 gained a reaction, 2 lost its own, 3 never had any
      { messages: list(message(1), message(2), message(3)), reactions: { "1": [{ emoji: "👍", count: 2 }] } },
    );
    expect(merged).toMatchObject({ added: 0, updated: 2, unchanged: 1 });
  });

  it("leaves a message alone when the newer export times it differently: it may be another message", () => {
    const original = { path: "media/A/photo.jpg", status: "original" as const };
    const old = {
      messages: list(message(1), message(2, 2, { kind: "image", media: original }), message(3)),
      reactions: { "2": [{ emoji: "👍", count: 1 }] },
    };
    const incoming = {
      // Far outside the tolerance, and with other contents
      messages: list(message(1), message(2, 500, { text: "somebody else's words" }), message(3)),
      reactions: { "2": [{ emoji: "😡", count: 4 }] },
    };

    const merged = mergeConversation(old, incoming);

    const kept = merged.messages.find((m) => m.id === "2")!;
    expect(kept).toEqual(old.messages.find((m) => m.id === "2")!);
    expect(merged.conflicting).toEqual(["2"]);
    // Not added, updated, unchanged or missing: its own count
    expect(merged).toMatchObject({ added: 0, updated: 0, unchanged: 2, missing: [] });
    expect(merged.reactions).toEqual({ "2": [{ emoji: "👍", count: 1 }] });
    expect(merged.protectedMedia).toEqual(["media/A/photo.jpg"]);
    expect(ids(merged.messages).sort()).toEqual(["1", "2", "3"]);
  });

  it("keeps a message it leaves alone where its own time puts it, not where the export has its number", () => {
    const old = list(message(1), message(2), message(3), message(4), message(5));
    // The export has another message under number 2, sent after everything else
    const incoming = list(message(1), message(2, 900, { text: "another message" }), message(3), message(4), message(5), message(6));

    const merged = mergeConversation({ messages: old }, { messages: incoming });

    expect(ids(merged.messages)).toEqual(["6", "5", "4", "3", "2", "1"]);
    const times = merged.messages.map((m) => m.timestamp);
    expect(times).toEqual([...times].sort((a, b) => b - a));
    expect(merged.messages.find((m) => m.id === "2")!.text).toBe("message 2");
  });

  it("orders what it keeps among itself, the missing and the left-alone together", () => {
    const old = list(message(1), message(2), message(3), message(4));
    // 1 and 3 are gone from the export; 2 and 4 are other messages there
    const incoming = list(message(2, 800), message(4, 900), message(5));

    const merged = mergeConversation({ messages: old }, { messages: incoming });

    expect(ids(merged.messages)).toEqual(["5", "4", "3", "2", "1"]);
    expect(merged.missing.sort()).toEqual(["1", "3"]);
    expect(merged.conflicting.sort()).toEqual(["2", "4"]);
  });

  it("takes a message whose time moved within the tolerance as the same message", () => {
    const moved = { ...message(1), timestamp: message(1).timestamp + TIMESTAMP_TOLERANCE_MS, text: "edited" };
    const merged = mergeConversation({ messages: list(message(1)) }, { messages: [moved] });
    expect(merged.conflicting).toEqual([]);
    expect(merged.messages[0].text).toBe("edited");
    expect(merged.updated).toBe(1);
  });

  it("changes neither list it was given", () => {
    const old = list(message(1), message(2));
    const incoming = list(message(2, 2, { text: "edited" }), message(3));
    const before = JSON.stringify([old, incoming]);
    mergeConversation({ messages: old }, { messages: incoming });
    expect(JSON.stringify([old, incoming])).toBe(before);
  });
});

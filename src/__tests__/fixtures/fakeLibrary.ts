import type { ChatExport } from "../../model/chat";
import { getSource } from "../../sources";
import { ServerArchiveStore, type Finding } from "../../storage";

/**
 * A stand-in for the ChatLens server's API (server/http.ts), answering from exports held
 * in memory: the same paths and the same JSON, so the app's server backend can be tested
 * without a server. Archives get the IDs "1", "2", … in the order given; the last one is
 * listed first, as the most recently changed.
 */
export interface FakeLibrary {
  store: ServerArchiveStore;
  /** The path and query of every request, in order. */
  requests: string[];
  /** Makes requests whose path matches fail with this status, until cleared. */
  failing: { pattern: RegExp; status: number } | null;
  /** Makes every answer wait this long. */
  delayMs: number;
  /**
   * Makes requests whose path and query match go wrong as a network does, until cleared:
   * "network" never answers (the request is rejected), "body" answers and then breaks
   * off while the answer is being read.
   */
  breaking: { pattern: RegExp; how: "network" | "body" } | null;
  /** The contact pictures the server keeps, by key. */
  pictures: Map<string, Blob>;
  /** What analyses marked: by archive ID, then conversation ID, then message ID. None unless set. */
  findings: Record<string, Record<string, Record<string, Finding[]>>>;
  /** Every request that changes something: its method, path and the headers it came with. */
  changes: { method: string; path: string; headers: Record<string, string> }[];
}

export interface FakeArchive {
  data: ChatExport;
  label: string;
  /** The contents of its media files, by key. */
  media?: Record<string, string>;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

export function fakeLibrary(archives: FakeArchive[]): FakeLibrary {
  const summaryOf = (index: number) => {
    const { data, label } = archives[index];
    return {
      id: String(index + 1),
      source: data.source,
      ownerId: data.ownerId,
      exportedAt: data.exportedAt,
      label,
    };
  };

  /** Contact pictures, with the server's rules: a real key, and only what it takes for a picture. */
  function answerAvatars(url: URL, path: string[], init?: RequestInit): Response {
    if (path.length === 1) return json([...library.pictures.keys()].sort().map((key) => ({ key })));
    const key = url.searchParams.get("key") ?? "";
    const method = init?.method ?? "GET";
    if (method === "GET") {
      const picture = library.pictures.get(key);
      return picture ? new Response(picture) : json({ error: "Picture not found" }, 404);
    }
    if (key === "" || key.startsWith("session:")) return json({ error: "A picture needs a key." }, 400);
    if (method === "DELETE") {
      library.pictures.delete(key);
      return json({ removed: key });
    }
    const body = init?.body;
    if (!(body instanceof Blob) || body.type === "image/svg+xml") {
      return json({ error: "That isn't a picture ChatLens can keep (PNG, JPEG, GIF, WebP, AVIF or BMP)." }, 415);
    }
    library.pictures.set(key, body);
    return json({ key });
  }

  function answer(url: URL, init?: RequestInit): Response {
    const path = url.pathname.replace(/^\/api\//, "").split("/");
    if (path[0] === "health") return json({ app: "chatlens", api: 1 });
    if (path[0] === "avatars") return answerAvatars(url, path, init);
    if (path[0] !== "archives") return json({ error: "Endpoint not found" }, 404);

    if (path.length === 1) {
      const wanted = url.searchParams.get("conversation");
      const message = url.searchParams.get("message");
      const has = (data: ChatExport) => {
        if (wanted === null) return true;
        const conversation = data.conversations.find((c) => c.id === wanted);
        if (!conversation) return false;
        return message === null || conversation.messages.some((m) => m.id === message);
      };
      return json(
        archives
          .map((_, index) => index)
          .filter((i) => has(archives[i].data))
          .reverse()
          .map(summaryOf),
      );
    }

    const index = Number(path[1]) - 1;
    const archive = archives[index];
    if (!archive) return json({ error: "Archive not found" }, 404);
    const { data } = archive;

    if (path.length === 2) {
      const source = getSource(data.source);
      return json({
        archive: summaryOf(index),
        people: data.people ?? {},
        conversations: data.conversations.map((conversation) => {
          const { messages, ...rest } = conversation;
          // Reactions come with the messages, not with the list
          delete rest.reactions;
          return {
            ...rest,
            messageCount: messages.length,
            preview: source.preview(messages, data.ownerId),
          };
        }),
        mediaKeys: Object.keys(archive.media ?? {}).sort(),
      });
    }

    if (path[2] === "conversation") {
      const conversation = data.conversations.find((c) => c.id === url.searchParams.get("id"));
      if (!conversation) return json({ error: "Conversation not found" }, 404);
      return json({ messages: conversation.messages, reactions: conversation.reactions });
    }

    if (path[2] === "findings") {
      return json({ findings: library.findings[path[1]]?.[url.searchParams.get("id") ?? ""] ?? {} });
    }

    if (path[2] === "media") {
      const contents = archive.media?.[url.searchParams.get("key") ?? ""];
      return contents === undefined
        ? json({ error: "Media file not found" }, 404)
        : new Response(contents);
    }
    return json({ error: "Endpoint not found" }, 404);
  }

  const library: FakeLibrary = {
    requests: [],
    failing: null,
    delayMs: 0,
    breaking: null,
    pictures: new Map(),
    findings: {},
    changes: [],
    store: new ServerArchiveStore("/api/", async (input, init) => {
      const url = new URL(input, "http://chatlens.test");
      library.requests.push(url.pathname + url.search);
      if (init?.method && init.method !== "GET") {
        library.changes.push({
          method: init.method,
          path: url.pathname + url.search,
          headers: (init.headers ?? {}) as Record<string, string>,
        });
      }
      if (library.delayMs) await new Promise((resolve) => setTimeout(resolve, library.delayMs));
      if (library.failing?.pattern.test(url.pathname)) {
        return json({ error: "Synthetic failure" }, library.failing.status);
      }
      const breaking = library.breaking?.pattern.test(url.pathname + url.search) ? library.breaking.how : null;
      if (breaking === "network") throw new TypeError("Failed to fetch");
      const response = answer(url, init);
      if (breaking === "body") {
        const cutShort = () => Promise.reject(new TypeError("The connection was closed before the answer was complete"));
        return Object.assign(response, { blob: cutShort, json: cutShort, text: cutShort });
      }
      return response;
    }),
  };
  return library;
}

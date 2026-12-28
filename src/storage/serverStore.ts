import type { MediaFiles, RemoteMediaFile } from "../model/chat";
import {
  MEMORY_ARCHIVE_PREFIX,
  type ArchiveFilter,
  type ArchiveStore,
  type ArchiveSummary,
  type AvatarBackend,
  type ConversationContents,
  type Finding,
  type FindingRun,
  type FindingsReader,
  type FindingsResult,
  type FindingsScan,
  type ImportPreview,
  type ImportResult,
  type LibraryManager,
  type LibraryOverview,
  type OpenedArchive,
} from "./types";

/** What a ChatLens server answers on `api/health` (server/http.ts). */
const HEALTH = { app: "chatlens", api: 1 };
/** A page that isn't on a ChatLens server shouldn't wait long to find that out. */
const HEALTH_TIMEOUT_MS = 2000;

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/**
 * The library a ChatLens server keeps: archives are listed and read over its API, a
 * conversation's messages only when it is opened, and media straight from its URLs.
 */
export class ServerArchiveStore implements ArchiveStore {
  readonly kind = "server";

  /**
   * Contact pictures are kept by the server, with the library: chosen in one browser, they
   * are there in every other. The server decides what it keeps (a real picture, of a
   * reasonable size, under a key that names someone beyond this page), and a refusal
   * comes back as a rejection, which the avatar store shows as "not saved".
   */
  readonly avatars: AvatarBackend = {
    readAll: async () => {
      // Not being able to list them at all is a failure, and is thrown: the caller tries
      // again later. It is not the same as a library with no pictures
      const entries = await this.read<{ key: string }[]>("avatars");
      const pictures: Record<string, Blob> = {};
      // Each on its own: a picture that can't be fetched or read (the server refuses, the
      // network drops, the answer is cut short) is left out, and costs none of the others
      const results = await Promise.allSettled(
        entries.map(async ({ key }) => {
          const response = await this.fetchFn(this.apiBase + pictureUrl(key));
          if (response.ok) pictures[key] = await response.blob();
        }),
      );
      for (const [index, result] of results.entries()) {
        if (result.status === "rejected") {
          console.warn("[avatars] Couldn't read the picture for", entries[index].key, result.reason);
        }
      }
      return pictures;
    },
    put: async (key, picture) => {
      await this.change("PUT", pictureUrl(key), picture);
      return true;
    },
    remove: async (key) => {
      await this.change("DELETE", pictureUrl(key));
    },
  };

  private mediaByArchive = new Map<string, MediaFiles>();

  /** `apiBase` is where the API is, ending in a slash: "/api/" on the server itself. */
  constructor(
    private apiBase: string,
    private fetchFn: Fetch = (input, init) => fetch(input, init),
  ) {}

  private async read<T>(path: string): Promise<T> {
    const response = await this.fetchFn(this.apiBase + path, {
      headers: { Accept: "application/json" },
    });
    if (!response.ok) {
      throw new Error(
        response.status === 404
          ? "The library no longer has this."
          : `The library server answered ${response.status}.`,
      );
    }
    return (await response.json()) as T;
  }

  /**
   * Asks the server to change the library. The header says the request is the app's own:
   * the server takes no change without it (see isOwnRequest in server/http.ts). A refusal
   * comes back in the server's own words, which are written for the user.
   */
  private async change<T>(method: "POST" | "PUT" | "DELETE", path: string, body?: unknown): Promise<T> {
    // A file goes as it is; anything else as JSON
    const sent =
      body === undefined
        ? {}
        : body instanceof Blob
          ? { type: body.type || "application/octet-stream", body }
          : { type: "application/json", body: JSON.stringify(body) };
    const response = await this.fetchFn(this.apiBase + path, {
      method,
      headers: {
        Accept: "application/json",
        "X-ChatLens": "1",
        ...("type" in sent ? { "Content-Type": sent.type } : {}),
      },
      ...("body" in sent ? { body: sent.body } : {}),
    });
    if (!response.ok) {
      const said = (await response.json().catch(() => null)) as { error?: unknown } | null;
      throw new Error(
        typeof said?.error === "string" ? said.error : `The library server answered ${response.status}.`,
      );
    }
    return (await response.json()) as T;
  }

  readonly library: LibraryManager = {
    overview: () => this.read<LibraryOverview>("library"),
    previewImport: (source, path) => this.change<ImportPreview>("POST", "imports/preview", { source, path }),
    // The token ties the import to the preview: the server refuses if anything it
    // described has changed since
    runImport: (preview, options) =>
      this.change<ImportResult>("POST", "imports", {
        source: preview.source,
        path: preview.path,
        token: preview.token,
        separate: options?.separate === true,
      }),
    removeArchive: async (archiveId) => {
      await this.change("DELETE", `archives/${archivePath(archiveId)}`);
      this.release(archiveId);
    },
  };

  readonly findings: FindingsReader = {
    list: (filter = {}) => {
      const query = new URLSearchParams();
      const add = (name: string, value: string | number | boolean | undefined) => {
        if (value !== undefined && value !== "") query.set(name, String(value));
      };
      add("run", filter.run);
      add("severity", filter.severities?.join(","));
      add("category", filter.categories?.join(","));
      add("mine", filter.mine);
      add("q", filter.query?.trim());
      add("order", filter.order);
      add("limit", filter.limit);
      add("offset", filter.offset);
      const asked = query.toString();
      return this.read<FindingsResult>(`findings${asked ? `?${asked}` : ""}`);
    },
    runs: async () => (await this.read<{ runs: FindingRun[] }>("findings/runs")).runs,
    ofConversation: async (archiveId, conversationId) =>
      (
        await this.read<{ findings: Record<string, Finding[]> }>(
          `archives/${archivePath(archiveId)}/findings?id=${encodeURIComponent(conversationId)}`,
        )
      ).findings,
    rescan: () => this.change<FindingsScan>("POST", "findings/scan"),
  };

  listArchives(filter?: ArchiveFilter): Promise<ArchiveSummary[]> {
    let query = "";
    if (filter?.conversationId !== undefined) {
      query = `?conversation=${encodeURIComponent(filter.conversationId)}`;
      if (filter.messageId !== undefined) query += `&message=${encodeURIComponent(filter.messageId)}`;
    }
    return this.read<ArchiveSummary[]>(`archives${query}`);
  }

  /** Forgets which media an archive has; opening it again asks the server anew. */
  release(archiveId: string): void {
    this.mediaByArchive.delete(archiveId);
  }

  async openArchive(archiveId: string): Promise<OpenedArchive> {
    const { mediaKeys, ...opened } = await this.read<OpenedArchive & { mediaKeys: string[] }>(
      `archives/${archivePath(archiveId)}`,
    );
    this.mediaByArchive.set(
      archiveId,
      remoteMedia(mediaKeys, this.apiBase + `archives/${archivePath(archiveId)}/media`, this.fetchFn),
    );
    return opened;
  }

  async loadConversation(archiveId: string, conversationId: string): Promise<ConversationContents> {
    return this.read<ConversationContents>(
      `archives/${archivePath(archiveId)}/conversation?id=${encodeURIComponent(conversationId)}`,
    );
  }

  media(archiveId: string): MediaFiles | undefined {
    return this.mediaByArchive.get(archiveId);
  }
}

/** Where a key's picture is, from the API's base. Keys hold colons, plus signs and more. */
const pictureUrl = (key: string) => `avatars/picture?key=${encodeURIComponent(key)}`;

/** A server archive's ID as part of a URL. An upload's ID never gets this far. */
function archivePath(archiveId: string): string {
  if (archiveId.startsWith(MEMORY_ARCHIVE_PREFIX)) {
    throw new Error(`Archive "${archiveId}" is an upload, not in the library.`);
  }
  return encodeURIComponent(archiveId);
}

/**
 * An archive's media on the server. Which files it has is known up front (the adapters ask
 * as they build a conversation), and a file is only fetched when something shows it.
 */
function remoteMedia(keys: string[], mediaUrl: string, fetchFn: Fetch): MediaFiles {
  const known = new Set(keys);
  const files = new Map<string, RemoteMediaFile>();

  return {
    has: (key) => known.has(key),
    get(key) {
      if (!known.has(key)) return undefined;
      let file = files.get(key);
      if (!file) {
        const url = `${mediaUrl}?key=${encodeURIComponent(key)}`;
        // Read once: the adapters ask for the same small file (Skype's metadata) several
        // times while showing one attachment
        let text: Promise<string> | undefined;
        file = {
          url,
          text: () =>
            (text ??= fetchFn(url)
              .then((response) => {
                if (!response.ok) throw new Error(`The library server answered ${response.status}.`);
                return response.text();
              })
              .catch((error) => {
                // A failure isn't kept, so the next read tries again
                text = undefined;
                throw error;
              })),
        };
        files.set(key, file);
      }
      return file;
    },
  };
}

/**
 * Whether a ChatLens server answers at `apiBase`. Anything else there (a static host's
 * 404, a dev server's own page, nothing at all) means there is none.
 */
export async function hasServer(
  apiBase: string,
  fetchFn: Fetch = (input, init) => fetch(input, init),
): Promise<boolean> {
  try {
    const response = await fetchFn(`${apiBase}health`, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
    });
    if (!response.ok) return false;
    const answer = (await response.json()) as Partial<typeof HEALTH> | null;
    return answer?.app === HEALTH.app && answer.api === HEALTH.api;
  } catch {
    return false;
  }
}

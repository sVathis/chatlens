import { afterEach, describe, expect, it } from "bun:test";
import { existsSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import viberSample from "../../src/__tests__/fixtures/viberSample.json";
import { HEALTH } from "../http";
import { tempDir, writeSourceFiles } from "../testing/synthetic";

const MAIN = resolve(import.meta.dir, "../main.ts");
const MCP_TOKEN = "synthetic-token-0123456789abcdef0123456789";

let stop: (() => Promise<void>) | null = null;
afterEach(async () => {
  await stop?.();
  stop = null;
});

/** Starts the server as `bun run server` does, on a free port, and waits until it answers. */
async function start(env: Record<string, string>, entry = MAIN): Promise<string> {
  // A port nothing else has: taken, then given back just before the server asks for it
  const probe = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response() });
  const port = probe.port;
  probe.stop(true);

  const child = Bun.spawn([process.execPath, entry], {
    env: { ...process.env, CHATLENS_HOST: "127.0.0.1", PORT: String(port), ...env },
    stdout: "pipe",
    stderr: "inherit",
  });
  stop = async () => {
    child.kill("SIGTERM");
    await child.exited;
  };

  const base = `http://127.0.0.1:${port}`;
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      if ((await fetch(`${base}/api/health`)).ok) return base;
    } catch {
      // Not listening yet
    }
    await Bun.sleep(50);
  }
  throw new Error("The server didn't start");
}

describe("the server as it is run", () => {
  it("creates its library in CHATLENS_DATA and serves the API and the built app", async () => {
    const dataDir = join(tempDir("main-data"), "library");
    const staticDir = tempDir("main-static");
    writeSourceFiles(staticDir, { "index.html": "<!doctype html>built app" });

    try {
      const base = await start({ CHATLENS_DATA: dataDir, CHATLENS_STATIC: staticDir });

      expect(await (await fetch(`${base}/api/health`)).json()).toEqual(HEALTH);
      // A new library is empty
      expect(await (await fetch(`${base}/api/archives`)).json()).toEqual([]);
      expect(existsSync(join(dataDir, "chatlens.db"))).toBe(true);
      expect(existsSync(join(dataDir, "media"))).toBe(true);
      expect(await (await fetch(`${base}/`)).text()).toBe("<!doctype html>built app");
      // A request to change the library that isn't the app's own is turned away
      expect((await fetch(`${base}/api/imports`, { method: "POST" })).status).toBe(403);
    } finally {
      await stop?.();
      stop = null;
      rmSync(resolve(dataDir, ".."), { recursive: true, force: true });
      rmSync(staticDir, { recursive: true, force: true });
    }
  });

  it("works as the single file the Docker image runs, importing and MCP included", async () => {
    // What `bun run build:server` makes: the server and everything it imports, in one file
    const outdir = tempDir("main-bundle");
    const built = await Bun.build({ entrypoints: [MAIN], target: "bun", outdir });
    expect(built.success).toBe(true);
    const dataDir = tempDir("main-data");
    const sources = tempDir("main-sources");
    writeSourceFiles(join(sources, "viber", "phone"), {
      "viber_export.json": JSON.stringify(viberSample),
      "media/Alice Example/2023-11-14_104_photo1.jpg": "photo",
    });

    try {
      const base = await start(
        {
          CHATLENS_DATA: dataDir,
          CHATLENS_STATIC: join(dataDir, "no-such-dist"),
          CHATLENS_SOURCE_VIBER: join(sources, "viber"),
          CHATLENS_SOURCE_SKYPE: join(sources, "skype"),
          CHATLENS_MCP_TOKEN: MCP_TOKEN,
        },
        join(outdir, "main.js"),
      );
      const own = { "X-ChatLens": "1", "Content-Type": "application/json" };
      const body = { source: "viber", path: "phone" };

      const overview = (await (await fetch(`${base}/api/library`)).json()) as {
        sources: { source: string; available: boolean; exports: { path: string }[] }[];
      };
      expect(overview.sources.find((s) => s.source === "viber")!.exports.map((e) => e.path)).toEqual(["phone"]);
      // A folder that was named but isn't there is said to be missing, not read
      expect(overview.sources.find((s) => s.source === "skype")!.available).toBe(false);

      const preview = (await (
        await fetch(`${base}/api/imports/preview`, { method: "POST", headers: own, body: JSON.stringify(body) })
      ).json()) as { action: string; token: string };
      expect(preview.action).toBe("new");
      const imported = await fetch(`${base}/api/imports`, {
        method: "POST",
        headers: own,
        body: JSON.stringify({ ...body, token: preview.token }),
      });
      expect(imported.status).toBe(200);

      const [archive] = (await (await fetch(`${base}/api/archives`)).json()) as { id: string; source: string }[];
      expect(archive.source).toBe("viber");
      const opened = (await (await fetch(`${base}/api/archives/${archive.id}`)).json()) as { mediaKeys: string[] };
      expect(opened.mediaKeys).toEqual(["media/Alice Example/2023-11-14_104_photo1.jpg"]);

      // An assistant finds the imported messages over MCP, with the token
      const mcp = (body: unknown, token = MCP_TOKEN) =>
        fetch(`${base}/mcp`, {
          method: "POST",
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
      const initialized = (await (
        await mcp({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } })
      ).json()) as { result: { serverInfo: { name: string } } };
      expect(initialized.result.serverInfo.name).toBe("chatlens");
      const searched = (await (
        await mcp({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: "search_messages", arguments: { query: "quarterly" } },
        })
      ).json()) as { result: { structuredContent: { hits: { archiveId: string; link: string }[] } } };
      expect(searched.result.structuredContent.hits).toEqual([
        expect.objectContaining({ archiveId: archive.id, link: "#conversationId=viber%3A10&messageId=107" }),
      ]);
      expect((await mcp({ jsonrpc: "2.0", id: 3, method: "ping" }, "x".repeat(40))).status).toBe(401);
    } finally {
      await stop?.();
      stop = null;
      for (const dir of [outdir, dataDir, sources]) rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reads the findings folder it is given when it starts", async () => {
    const dataDir = tempDir("main-data");
    const findingsDir = tempDir("main-findings");
    // A made-up finding, in the shape the analysis writes
    writeSourceFiles(findingsDir, {
      "viber-analysis-1/findings.json": JSON.stringify([
        { viber_id: "101", conversation_id: "viber:10", category: "sarcasm", severity: "low", confidence: "low", quote: "Hello there" },
      ]),
    });

    try {
      const base = await start({ CHATLENS_DATA: dataDir, CHATLENS_FINDINGS: findingsDir });
      let runs: { run: string; findings: number }[] = [];
      for (let attempt = 0; attempt < 100 && runs.length === 0; attempt++) {
        ({ runs } = (await (await fetch(`${base}/api/findings/runs`)).json()) as { runs: typeof runs });
        if (runs.length === 0) await Bun.sleep(50);
      }
      expect(runs).toMatchObject([{ run: "viber-analysis-1", findings: 1 }]);
      const { total } = (await (await fetch(`${base}/api/findings`)).json()) as { total: number };
      expect(total).toBe(1);
    } finally {
      await stop?.();
      stop = null;
      rmSync(dataDir, { recursive: true, force: true });
      rmSync(findingsDir, { recursive: true, force: true });
    }
  });

  it("won't start with an MCP token too short to be safe", async () => {
    const dataDir = tempDir("main-data");
    try {
      const child = Bun.spawn([process.execPath, MAIN], {
        env: { ...process.env, CHATLENS_HOST: "127.0.0.1", PORT: "0", CHATLENS_DATA: dataDir, CHATLENS_MCP_TOKEN: "short" },
        stdout: "pipe",
        stderr: "pipe",
      });
      expect(await child.exited).toBe(1);
      expect(await new Response(child.stderr).text()).toContain("CHATLENS_MCP_TOKEN is too short");
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("has no MCP endpoint without a token", async () => {
    const dataDir = tempDir("main-data");
    try {
      const base = await start({ CHATLENS_DATA: dataDir, CHATLENS_STATIC: join(dataDir, "no-such-dist") });
      const response = await fetch(`${base}/mcp`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }),
      });
      expect(response.status).toBe(404);
    } finally {
      await stop?.();
      stop = null;
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("serves the API alone when the app isn't built", async () => {
    const dataDir = tempDir("main-data");
    try {
      const base = await start({
        CHATLENS_DATA: dataDir,
        CHATLENS_STATIC: join(dataDir, "no-such-dist"),
      });

      expect((await fetch(`${base}/api/health`)).status).toBe(200);
      expect((await fetch(`${base}/`)).status).toBe(404);
    } finally {
      await stop?.();
      stop = null;
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

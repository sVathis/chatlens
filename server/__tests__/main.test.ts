import { afterEach, describe, expect, it } from "bun:test";
import { existsSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { HEALTH } from "../http";
import { tempDir, writeSourceFiles } from "../testing/synthetic";

const MAIN = resolve(import.meta.dir, "../main.ts");

let stop: (() => Promise<void>) | null = null;
afterEach(async () => {
  await stop?.();
  stop = null;
});

/** Starts the server as `bun run server` does, on a free port, and waits until it answers. */
async function start(env: Record<string, string>): Promise<string> {
  // A port nothing else has: taken, then given back just before the server asks for it
  const probe = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response() });
  const port = probe.port;
  probe.stop(true);

  const child = Bun.spawn([process.execPath, MAIN], {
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

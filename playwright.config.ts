import { defineConfig, devices } from "@playwright/test";

// Browser tests for behaviour jsdom can't reproduce, such as report links reusing a
// named ChatLens tab. Run with `bun run test:e2e` after
// `bunx playwright install chromium firefox`.
const PORT = 4179;
export const CHATLENS_E2E_BASE_URL = `http://127.0.0.1:${PORT}/`;

// The same app with a server library behind it (e2e/serverLibrary.spec.ts): a ChatLens
// server holding synthetic archives, and a second dev server that passes /api on to it.
// The first dev server has no /api, so every other test runs without a server, as on
// GitHub Pages.
const LIBRARY_PORT = 4178;
const LIBRARY_API_PORT = 4181;
export const CHATLENS_E2E_LIBRARY_URL = `http://127.0.0.1:${LIBRARY_PORT}/`;
const IMPORT_PORT = 4177;
const IMPORT_API_PORT = 4182;
export const CHATLENS_E2E_IMPORT_URL = `http://127.0.0.1:${IMPORT_PORT}/`;
// CHATLENS_BUN names the Bun to run the server with, where it isn't on the PATH
const BUN = process.env.CHATLENS_BUN || "bun";

const vite = "node node_modules/vite/bin/vite.js";

export default defineConfig({
  testDir: "e2e",
  timeout: 60_000,
  forbidOnly: !!process.env.CI,
  reporter: "list",
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    { name: "firefox", use: { ...devices["Desktop Firefox"] } },
  ],
  webServer: [
    {
      // CHATLENS_E2E_PREVIEW=1 tests the production build instead of the dev server.
      // Tests that inspect the store (window.__CHATLENS_STORE__) need the dev server.
      command: process.env.CHATLENS_E2E_PREVIEW
        ? `${vite} build && ${vite} preview --host 127.0.0.1 --port ${PORT} --strictPort`
        : `${vite} --host 127.0.0.1 --port ${PORT} --strictPort`,
      url: CHATLENS_E2E_BASE_URL,
      reuseExistingServer: !process.env.CI,
    },
    {
      command: `"${BUN}" e2e/server/start.ts`,
      env: { PORT: String(LIBRARY_API_PORT) },
      url: `http://127.0.0.1:${LIBRARY_API_PORT}/api/health`,
      reuseExistingServer: !process.env.CI,
    },
    {
      command: `${vite} --host 127.0.0.1 --port ${LIBRARY_PORT} --strictPort`,
      env: { CHATLENS_API: `http://127.0.0.1:${LIBRARY_API_PORT}` },
      url: CHATLENS_E2E_LIBRARY_URL,
      reuseExistingServer: !process.env.CI,
    },
    // A library that starts empty, with source folders to import from
    // (e2e/libraryImport.spec.ts). Apart from the one above, whose tests count on what
    // it holds staying the same.
    {
      command: `"${BUN}" e2e/server/start.ts`,
      env: { PORT: String(IMPORT_API_PORT), CHATLENS_E2E_IMPORT: "1" },
      url: `http://127.0.0.1:${IMPORT_API_PORT}/api/health`,
      reuseExistingServer: !process.env.CI,
    },
    {
      command: `${vite} --host 127.0.0.1 --port ${IMPORT_PORT} --strictPort`,
      env: { CHATLENS_API: `http://127.0.0.1:${IMPORT_API_PORT}` },
      url: CHATLENS_E2E_IMPORT_URL,
      reuseExistingServer: !process.env.CI,
    },
  ],
});

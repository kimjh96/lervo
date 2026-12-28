// The built app check (ADE performance, "Size"). It builds the app itself, as the shell loads it,
// and opens it in a headless WebKit. The harness pages mount parts of the window with their chunks
// asked for by the page, so none of them sees whether the frame still asks for a chunk that only
// the frame loads. Without a shell the app reaches no session host, which is the one state the
// sidebar footer must always say: when the frame does not load the footer's chunk, the window says
// nothing (Nari on #2735).
//
//   PLAYWRIGHT_SKIP_BROWSER_GC=1 pnpm exec playwright-core install webkit
//   node scripts/check-built-app.mjs
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";

import { openServed, serve, webkit } from "./harness-page.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const MESSAGES = JSON.parse(readFileSync(join(root, "src/i18n/messages.en.json"), "utf8"));
const START_FAILED = MESSAGES["connection.notice.startFailed"].defaultMessage;
/** The app's own window, so the sidebar stands beside the start screen. */
const VIEWPORT = { width: 1280, height: 800 };
/** How long a loaded runner may take to load the chunk and open the notice's space. */
const NOTICE_WAIT_MS = 15_000;

const checks = {
  "the sidebar's footer says Lervo could not start when no session host answers": async (page) => {
    await page
      .getByRole("status")
      .getByText(START_FAILED, { exact: true })
      .waitFor({ state: "visible", timeout: NOTICE_WAIT_MS });
  },
};

const directory = mkdtempSync(join(tmpdir(), "lervo-built-app-"));
let failed = 0;
try {
  await build({
    root,
    configFile: join(root, "vite.config.ts"),
    logLevel: "warn",
    build: { outDir: directory, emptyOutDir: true },
  });
  const site = await serve(directory);
  const browser = await (await webkit()).launch();
  try {
    for (const [name, check] of Object.entries(checks)) {
      const page = await browser.newPage({ viewport: VIEWPORT });
      try {
        await openServed(page, site);
        await check(page);
        process.stdout.write(`ok      ${name}\n`);
      } catch (error) {
        failed += 1;
        process.stdout.write(`FAILED  ${name}\n        ${error.message}\n`);
      } finally {
        await page.close();
      }
    }
  } finally {
    await browser.close();
    site.close();
  }
} finally {
  rmSync(directory, { recursive: true, force: true });
}
process.exitCode = failed === 0 ? 0 : 1;

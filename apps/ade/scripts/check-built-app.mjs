// The built app check (ADE performance, "Size"). It builds the app itself, as the shell loads it,
// and opens it in a headless WebKit. The harness pages mount parts of the window with their chunks
// asked for by the page, so none of them sees whether the frame still asks for a chunk that only
// the frame loads. Without a shell the app reaches no session host, which is the one state the
// sidebar footer must always say: when the frame does not load the footer's chunk, the window says
// nothing (Nari on #2735). A browser calls text visible in a place of no height too, so the notice
// must also stand whole inside every box that holds it. The app is served `guarded`, so a chunk
// that the window's own content security policy would refuse fails here as well (Nari on #2740).
//
//   PLAYWRIGHT_SKIP_BROWSER_GC=1 pnpm exec playwright-core install webkit
//   node scripts/check-built-app.mjs
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { build } from "vite";

import { openServed, serve, webkit } from "./harness-page.mjs";
import { refusalsRaised } from "./page-refusals.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const MESSAGES = JSON.parse(readFileSync(join(root, "src/i18n/messages.en.json"), "utf8"));
const START_FAILED = MESSAGES["connection.notice.startFailed"].defaultMessage;
/** The app's own window, so the sidebar stands beside the start screen. */
const VIEWPORT = { width: 1280, height: 800 };
/** How long a loaded runner may take to load the chunk and open the notice's space. */
const NOTICE_WAIT_MS = 15_000;
/** How long to wait between two looks at the opening space. */
const POLL_MS = 50;
/** Boxes are laid out in fractions of a pixel, so their edges may differ by less than one. */
const EDGE_PX = 1;

/**
 * What keeps a person from seeing all of `shown`: its own or an outer style that hides it, or the
 * first box around it that does not hold it whole. Null when nothing does.
 */
function whatHides(shown, edge) {
  if (!shown.checkVisibility({ opacityProperty: true, visibilityProperty: true }))
    return "a style hides it";
  const { top, right, bottom, left, width, height } = shown.getBoundingClientRect();
  if (width < edge || height < edge) return `it is ${width} by ${height} px`;
  for (let box = shown.parentElement; box !== null; box = box.parentElement) {
    const held = box.getBoundingClientRect();
    if (
      top < held.top - edge ||
      right > held.right + edge ||
      bottom > held.bottom + edge ||
      left < held.left - edge
    )
      return `${width} by ${height} px reach past a box of ${held.width} by ${held.height} px: ${box.className}`;
  }
  return null;
}

/** Waits until `shown` stands whole in its place, whose space opens as the notice arrives. */
async function standsWhole(shown) {
  const end = Date.now() + NOTICE_WAIT_MS;
  let hidden = await shown.evaluate(whatHides, EDGE_PX);
  while (hidden !== null && Date.now() < end) {
    await delay(POLL_MS);
    hidden = await shown.evaluate(whatHides, EDGE_PX);
  }
  assert.ok(hidden === null, hidden);
}

const checks = {
  "the sidebar's footer says Lervo could not start when no session host answers": async (page) => {
    const text = page.getByText(START_FAILED, { exact: true });
    const notice = page.getByRole("status").filter({ has: text });
    // The notice has padding, so it is visible even when its sentence is not.
    const sentence = notice.getByText(START_FAILED, { exact: true });
    await sentence.waitFor({ state: "visible", timeout: NOTICE_WAIT_MS });
    await standsWhole(sentence);
    await standsWhole(notice);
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
  const site = await serve(directory, { guarded: true });
  const browser = await (await webkit()).launch();
  try {
    for (const [name, check] of Object.entries(checks)) {
      const page = await browser.newPage({ viewport: VIEWPORT });
      const errors = [];
      page.on("pageerror", (error) => errors.push(String(error)));
      try {
        await openServed(page, site);
        await check(page);
        await refusalsRaised(page);
        assert.ok(errors.length === 0, "the page raised errors");
        process.stdout.write(`ok      ${name}\n`);
      } catch (error) {
        failed += 1;
        process.stdout.write(
          `FAILED  ${name}\n        ${[error.message, ...errors].join("\n        ")}\n`,
        );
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

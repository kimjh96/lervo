// What the catalog's WebKit checks share: building the catalog, serving the build, starting
// Playwright's WebKit, and opening the page in one mode as the checks read it. The accessibility
// pass and the comparison with another revision use it (ADR-0760).
/* global document -- handed to the page */
import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { extname, join, normalize, resolve } from "node:path";

/** The catalog package's folder. */
export const PACKAGE_ROOT = resolve(import.meta.dirname, "..");

/**
 * Builds a catalog into `directory`: this package's by default, or the one at `root` with
 * `alias` naming where its design system packages are.
 */
export async function buildCatalog(directory, { root = PACKAGE_ROOT, alias = [] } = {}) {
  const { build } = await import("vite");
  const { default: react } = await import("@vitejs/plugin-react");
  await build({
    root,
    configFile: false,
    base: "./",
    logLevel: "warn",
    plugins: [react()],
    resolve: { alias },
    build: { target: "safari16", outDir: resolve(directory), emptyOutDir: true },
  });
}

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".woff2": "font/woff2",
  ".svg": "image/svg+xml",
};

/** Serves a built catalog's directory on a free local port. */
export function serve(directory) {
  const base = resolve(directory);
  const server = createServer((request, response) => {
    const path = normalize(decodeURIComponent(new URL(request.url, "http://localhost").pathname));
    const file = join(base, path === "/" ? "index.html" : path);
    if (!file.startsWith(base) || !existsSync(file) || !statSync(file).isFile()) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" });
    createReadStream(file).pipe(response);
  });
  return new Promise((done) => {
    server.listen(0, "127.0.0.1", () =>
      done({ url: `http://127.0.0.1:${server.address().port}/`, close: () => server.close() }),
    );
  });
}

/** Playwright's WebKit, from this package or from the directory `LERVO_PLAYWRIGHT` names. */
export function webkit() {
  const require = createRequire(import.meta.url);
  const location = process.env.LERVO_PLAYWRIGHT ?? "playwright-core";
  try {
    return require(location).webkit;
  } catch {
    throw new Error(
      "Playwright is not installed here; set LERVO_PLAYWRIGHT to the directory of playwright-core.",
    );
  }
}

/**
 * The catalog in a new page, in `mode`, with reduced motion and every finite animation at its end,
 * so a check reads the colors and places the page settles on.
 */
export async function openCatalog(browser, site, mode, viewport) {
  const page = await browser.newPage({ viewport, deviceScaleFactor: 1 });
  // A busy machine draws slowly; a slow page is not a failure of the interface.
  page.setDefaultTimeout(120_000);
  await page.emulateMedia({ colorScheme: mode, reducedMotion: "reduce" });
  await page.goto(site.url);
  await page.waitForSelector("section");
  await page.evaluate((theme) => {
    document.documentElement.dataset.theme = theme;
  }, mode);
  // A theme change runs the control color transitions; the checks read the colors they end on.
  await page.waitForTimeout(300);
  await page.evaluate(() => {
    for (const animation of document.getAnimations())
      if (animation.effect?.getComputedTiming().iterations !== Infinity) animation.finish();
  });
  return page;
}

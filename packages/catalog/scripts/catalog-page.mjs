// What the catalog's WebKit checks share: building the catalog, serving the build, starting
// Playwright's WebKit, and opening the page in one mode as the checks read it, with a load that
// hangs naming the requests it waited on. The accessibility pass and the comparison with another
// revision use it (ADR-0760).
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

/**
 * Serves a built catalog's directory on a free local port. `pending()` names the requests it is
 * still answering, neither answered in full nor closed, for `openServed` to report.
 */
export function serve(directory) {
  const base = resolve(directory);
  const answering = new Set();
  const server = createServer((request, response) => {
    const seen = { path: request.url, since: Date.now(), state: "received" };
    answering.add(seen);
    // A response ends once it is answered in full or its connection closes; one cut off midway
    // waits for nothing more, so a later timeout must not name it.
    response.on("finish", () => answering.delete(seen));
    response.on("close", () => answering.delete(seen));
    const path = normalize(decodeURIComponent(new URL(request.url, "http://localhost").pathname));
    const file = join(base, path === "/" ? "index.html" : path);
    if (!file.startsWith(base) || !existsSync(file) || !statSync(file).isFile()) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" });
    seen.state = "sending";
    createReadStream(file).pipe(response);
  });
  return new Promise((done) => {
    server.listen(0, "127.0.0.1", () =>
      done({
        url: `http://127.0.0.1:${server.address().port}/`,
        pending: () => [...answering],
        close: () => server.close(),
      }),
    );
  });
}

/**
 * Opens a page `serve` serves and waits for its load. A load that times out names every request
 * the page started and never finished, as WebKit and as the server saw it, so a load that hangs on
 * a runner says which request held it (pli_a7c6bec8).
 */
export async function openServed(page, site) {
  const start = Date.now();
  const started = new Map();
  const onRequest = (request) =>
    started.set(request, { url: request.url(), type: request.resourceType(), since: Date.now() });
  const onResponse = (response) => {
    const seen = started.get(response.request());
    if (seen !== undefined) seen.status = response.status();
  };
  const onFinished = (request) => started.delete(request);
  const onFailed = (request) => {
    const seen = started.get(request);
    if (seen !== undefined) seen.failure = request.failure()?.errorText ?? "failed";
  };
  page.on("request", onRequest);
  page.on("response", onResponse);
  page.on("requestfinished", onFinished);
  page.on("requestfailed", onFailed);
  try {
    await page.goto(site.url);
  } catch (error) {
    if (error?.name !== "TimeoutError") throw error;
    const at = (since) => `${since - start} ms`;
    const inPage = [...started.values()].map(
      (seen) =>
        `  page: ${seen.type} ${seen.url} from ${at(seen.since)}, ${
          seen.failure ?? (seen.status === undefined ? "no response" : `status ${seen.status}`)
        }`,
    );
    const onServer = site
      .pending()
      .map((seen) => `  server: ${seen.path} from ${at(seen.since)}, ${seen.state}`);
    const lines = [...inPage, ...onServer];
    error.message += `\nUnfinished requests:\n${lines.length === 0 ? "  none" : lines.join("\n")}`;
    throw error;
  } finally {
    page.off("request", onRequest);
    page.off("response", onResponse);
    page.off("requestfinished", onFinished);
    page.off("requestfailed", onFailed);
  }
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
  await openServed(page, site);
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

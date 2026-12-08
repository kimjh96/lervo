// What the interface's WebKit drivers share: building a page of `harness/`, serving it, and
// starting Playwright's WebKit (ADE performance, "Measurement"). The WebKit is Playwright's build,
// not the shell's system webview.
import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** Builds a page of the working tree, from its folder under the package, into a directory. */
async function buildFolder(folder, directory) {
  const { build: viteBuild } = await import("vite");
  const { default: react } = await import("@vitejs/plugin-react");
  await viteBuild({
    root: join(root, folder),
    configFile: false,
    base: "./",
    logLevel: "warn",
    plugins: [react()],
    resolve: {
      alias: [
        {
          find: /^@formatjs\/icu-messageformat-parser$/u,
          replacement: "@formatjs/icu-messageformat-parser/no-parser.js",
        },
        // The catalog reaches the session host's contract, whose package exports only built
        // files; the source builds without the package being built first.
        {
          find: /^@lervo\/session-host-contract$/u,
          replacement: join(root, "../../packages/session-host-contract/src/index.ts"),
        },
      ],
    },
    build: { target: "safari16", outDir: resolve(directory), emptyOutDir: true },
  });
}

/** Builds the working tree's page of `harness/<name>` into a directory. */
export const buildPage = (name, directory) => buildFolder(join("harness", name), directory);

/** Builds the working tree's component catalog into a directory. */
export const buildCatalog = (directory) => buildFolder("catalog", directory);

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".woff2": "font/woff2",
  ".svg": "image/svg+xml",
};

/** Serves a built page's directory on a free local port. */
export function serve(directory) {
  const base = resolve(directory);
  const server = createServer((request, response) => {
    const path = normalize(decodeURIComponent(new URL(request.url, "http://localhost").pathname));
    const file = join(base, path === "/" ? "index.html" : path);
    if (!file.startsWith(base) || !existsSync(file) || !statSync(file).isFile()) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, {
      "content-type": TYPES[extname(file)] ?? "application/octet-stream",
      // An isolated page reads the clock finer than WebKit's 1 ms, which frame times need.
      "cross-origin-opener-policy": "same-origin",
      "cross-origin-embedder-policy": "require-corp",
    });
    createReadStream(file).pipe(response);
  });
  return new Promise((done) => {
    server.listen(0, "127.0.0.1", () =>
      done({ url: `http://127.0.0.1:${server.address().port}/`, close: () => server.close() }),
    );
  });
}

/**
 * Opens a served page and waits for its load. A load that never comes names the requests still
 * unfinished, or none, so a check that times out says what held the page rather than only how long
 * it waited (pli_a7c6bec8).
 */
export async function open(page, url) {
  const unfinished = new Set();
  const start = (request) => unfinished.add(request);
  const end = (request) => unfinished.delete(request);
  page.on("request", start);
  page.on("requestfinished", end);
  page.on("requestfailed", end);
  try {
    await page.goto(url);
  } catch (error) {
    const held = [...unfinished].map((request) => request.url()).join(", ");
    error.message += `\n  unfinished requests: ${held === "" ? "none" : held}`;
    throw error;
  } finally {
    page.off("request", start);
    page.off("requestfinished", end);
    page.off("requestfailed", end);
  }
}

/** Playwright's WebKit, from this package or from the directory `LERVO_PLAYWRIGHT` names. */
export async function webkit() {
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

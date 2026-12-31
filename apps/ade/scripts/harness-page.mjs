// What the interface's WebKit drivers share: building a page of `test/harness/`, serving it, opening it,
// and starting Playwright's WebKit (ADE performance, "Measurement"). The WebKit is Playwright's
// build, not the shell's system webview.
import { createReadStream, existsSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { raiseRefusals } from "./page-refusals.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * Builds a page of the working tree, from its folder under the package, into a directory. How its
 * styles load is the app's own choice, read from the app's configuration.
 */
async function buildFolder(folder, directory) {
  const { build: viteBuild, loadConfigFromFile } = await import("vite");
  const { default: react } = await import("@vitejs/plugin-react");
  const app = await loadConfigFromFile(
    { command: "build", mode: "production" },
    join(root, "vite.config.ts"),
  );
  const { target, cssCodeSplit } = app.config.build;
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
        // A harness page reaches the session host's contract, whose package exports only built
        // files; the source builds without the package being built first.
        {
          find: /^@lervo\/session-host-contract$/u,
          replacement: join(root, "../../packages/session-host-contract/src/index.ts"),
        },
      ],
    },
    build: { target, cssCodeSplit, outDir: resolve(directory), emptyOutDir: true },
  });
}

/** The checks' pages, one folder each, under the ADE's own folder. */
const PAGES = join("test", "harness");

/** Builds the working tree's page `name` into a directory. */
export const buildPage = (name, directory) => buildFolder(join(PAGES, name), directory);

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".woff2": "font/woff2",
  ".svg": "image/svg+xml",
};

// The headers that isolate a page across origins, so it reads the clock finer than WebKit's 1 ms.
const ISOLATION = {
  "cross-origin-opener-policy": "same-origin",
  "cross-origin-embedder-policy": "require-corp",
};

/** The content security policy the shell gives its window, from the shell's own configuration. */
const windowPolicy = () =>
  JSON.parse(readFileSync(join(root, "src-tauri/tauri.conf.json"), "utf8")).app.security.csp;

// How long the server remembers a closed connection, longer than any page load waits.
const CLOSED_KEPT_MS = 60_000;
// How long before a load a connection may have closed and still be named with it: the page may have
// sent the load on it before it heard of the close.
const CLOSED_BEFORE_MS = 1000;
/** The site each opened page was loaded from, for its next load. */
const siteOf = new WeakMap();

/**
 * Serves a built page's directory on a free local port. `pending()` names the requests it is
 * still answering, neither answered in full nor closed, for `openServed` to report.
 * `connections(since)` names each connection open now or closed at or after `since`: when it
 * opened, how many requests it carried, when it last answered one, and when and how it closed. A
 * load that never reached the server then says whether the page opened a connection for it
 * (pli_5d240b17). `clock` stamps every time it records.
 *
 * A connection that was answered stays open until the server stops. Node closes one 6 s after its last
 * answer otherwise, so a page that a slow runner loads again just then would meet a closing one. One
 * such load ended as "Connection terminated unexpectedly"; whether that was the cause is not known
 * (pli_18fd61a7).
 *
 * Only a page that is `isolated` is answered with the headers that isolate it across origins. That
 * isolation is for measurements, which read the clock finer than WebKit's 1 ms. A check page never
 * gets it: in WebKit, opening an isolated page moves it to a new process, and on a runner such a
 * load can take the server's full answer and never commit (pli_5d240b17).
 *
 * A page that is `guarded` is held to the app window's own content security policy, so what the
 * window would refuse, the page refuses too, and `openServed` raises it as a page error.
 */
export function serve(directory, { clock = Date.now, isolated = false, guarded = false } = {}) {
  const base = resolve(directory);
  const headers = {
    ...(isolated ? ISOLATION : {}),
    ...(guarded ? { "content-security-policy": windowPolicy() } : {}),
  };
  const answering = new Set();
  const links = new Set();
  const linkOf = new WeakMap();
  const server = createServer((request, response) => {
    const seen = { path: request.url, since: clock(), state: "received" };
    answering.add(seen);
    const link = linkOf.get(request.socket);
    if (link !== undefined) {
      link.requests += 1;
      response.on("finish", () => (link.answered = clock()));
    }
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
    response.writeHead(200, {
      "content-type": TYPES[extname(file)] ?? "application/octet-stream",
      ...headers,
    });
    seen.state = "sending";
    createReadStream(file).pipe(response);
  });
  server.keepAliveTimeout = 0;
  server.on("connection", (socket) => {
    const now = clock();
    for (const old of links)
      if (old.closed !== undefined && now - old.closed > CLOSED_KEPT_MS) links.delete(old);
    const link = {
      opened: now,
      requests: 0,
      answered: undefined,
      closed: undefined,
      how: undefined,
    };
    links.add(link);
    linkOf.set(socket, link);
    socket.on("close", (failed) => {
      link.closed = clock();
      link.how = failed ? "error" : "ended";
    });
  });
  return new Promise((done) => {
    server.listen(0, "127.0.0.1", () =>
      done({
        url: `http://127.0.0.1:${server.address().port}/`,
        pending: () => [...answering],
        connections: (since) =>
          [...links].filter((link) => link.closed === undefined || link.closed >= since),
        close: () => {
          server.close();
          server.closeAllConnections();
        },
        isolated,
        guarded,
      }),
    );
  });
}

/**
 * Runs `load`, a load of `page` from `site`. One that fails names every request the page started and
 * never finished, as WebKit and as the server saw it, so a load that hangs on a runner says which
 * request held it (pli_a7c6bec8), and every connection open during it or closed shortly before.
 */
async function loadServed(page, site, load) {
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
    await load();
  } catch (error) {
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
    const links = site
      .connections(start - CLOSED_BEFORE_MS)
      .map(
        (link) =>
          `  opened at ${at(link.opened)}, ${link.requests} requests, ${
            link.answered === undefined ? "none answered" : `last answered at ${at(link.answered)}`
          }, ${link.closed === undefined ? "open" : `closed at ${at(link.closed)} (${link.how})`}`,
      );
    error.message += `\nConnections open during the load, or closed up to ${CLOSED_BEFORE_MS} ms before it:\n${links.length === 0 ? "  none" : links.join("\n")}`;
    throw error;
  } finally {
    page.off("request", onRequest);
    page.off("response", onResponse);
    page.off("requestfinished", onFinished);
    page.off("requestfailed", onFailed);
  }
}

/**
 * Opens a page `serve` serves and waits for its load. One that fails says what it waited on
 * (`loadServed`).
 * A page served `isolated` that loaded without its isolation stops with
 * `harness_page_not_isolated`: its clock would read whole milliseconds, and a measurement taken
 * with it would say nothing of that (Orin on #1775). A page served `guarded` raises
 * `content_refused` for each thing the app window's policy refuses.
 */
export async function openServed(page, site) {
  if (site.guarded) await raiseRefusals(page);
  siteOf.set(page, site);
  await loadServed(page, site, () => page.goto(site.url));
  if (site.isolated && (await page.evaluate(() => globalThis.crossOriginIsolated)) !== true)
    throw new Error(
      `harness_page_not_isolated: ${site.url} loaded without cross-origin isolation, so its clock reads whole milliseconds`,
    );
}

/** Loads a page that `openServed` opened again. One that fails says what it waited on. */
export const reloadServed = (page) => loadServed(page, siteOf.get(page), () => page.reload());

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

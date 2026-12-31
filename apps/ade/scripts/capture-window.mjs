// Captures the ADE's real window in light or dark (ADE craft rules, 17). It opens a window of its
// own over the scripted core, in the appearance it is given, and captures that window alone by its
// window number, so it never changes the system's appearance and never touches the user's window.
// The shell keeps a captured page's state apart from the user's window (`src-tauri/src/measure.rs`),
// and the script refuses a shell that does not.
//
// It needs the scripted core first:
//
//   node scripts/with-shared-target.mjs cargo build --release --locked -p lervo-session-host --example interface
//
// Usage: node scripts/capture-window.mjs --theme light|dark --out <directory>
//          [--scene start]
//          [--core with-projects|without-projects|with-held-answer|refusing|with-team]
//          [--frames 1] [--every-ms 100] [--shell <path>]
// `--core without-projects` serves a core with no project yet, so the window shows the first run.
// `--core with-held-answer` ends its conversation with a turn whose answer a hook held.
// `--core refusing` serves one that refuses each change a person makes and holds failure lines.
// `--core with-team` serves a team, one of whose agents cannot start, so a reply can mention them.
// It captures the installed app unless `--shell` names another shell. It writes
// `<scene>-<theme>-<n>.png` into the directory and prints what it captured as JSON. A capture needs
// the terminal's Screen Recording permission.
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";

import { INSTALLED_SHELL } from "./opened-shell.mjs";
import { environment, serveScriptedCore, sleep, waitForFile } from "./scripted-core.mjs";
import { sharedTargetDir, targetDir } from "./shared-target.mjs";
import { rerunHolding } from "./target-lock.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
/** What the shell reports when it reads the page's WebKit store in memory only (`measure.rs`). */
const PRIVATE_STORE = "lervo-measure-private-store";
const THEMES = ["light", "dark"];
/** What each `--core` adds to the scripted core's arguments. */
const CORES = {
  "with-projects": [],
  "without-projects": ["without-projects"],
  "with-held-answer": ["with-held-answer"],
  refusing: ["refusing"],
  "with-team": ["with-team"],
};
// The window turns opaque once its page reports a frame, or after 600 ms (`window.rs`).
const SETTLE_MS = 700;
/** How long a scene is given to report, its window's opening included. */
const REPORT_TIMEOUT_MS = 90_000;

function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exit(2);
}

/** The on-screen windows that the process `pid` owns, by window number. */
function windowsOf(pid) {
  const list = execFileSync(
    "osascript",
    [
      "-l",
      "JavaScript",
      "-e",
      'ObjC.import("CoreGraphics"); JSON.stringify(ObjC.deepUnwrap(ObjC.castRefToObject(' +
        "$.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly, $.kCGNullWindowID))))",
    ],
    { encoding: "utf8" },
  );
  return JSON.parse(list)
    .filter((window) => window.kCGWindowOwnerPID === pid && window.kCGWindowLayer === 0)
    .map((window) => window.kCGWindowNumber);
}

const { values: options } = parseArgs({
  options: {
    theme: { type: "string" },
    out: { type: "string" },
    scene: { type: "string", default: "start" },
    core: { type: "string", default: "with-projects" },
    frames: { type: "string", default: "1" },
    "every-ms": { type: "string", default: "100" },
    shell: { type: "string", default: INSTALLED_SHELL },
  },
});
const frames = Number(options.frames);
const everyMs = Number(options["every-ms"]);
if (!THEMES.includes(options.theme)) fail("--theme must be light or dark");
if (!Object.hasOwn(CORES, options.core)) fail(`--core must be ${Object.keys(CORES).join(" or ")}`);
if (options.out === undefined || !isAbsolute(options.out)) fail("--out must be an absolute path");
if (!Number.isInteger(frames) || frames < 1 || !(everyMs >= 0)) fail("bad --frames or --every-ms");
const shell = options.shell;
if (!existsSync(shell)) fail(`no shell at ${shell}`);
// An older shell would open the page in the user's own WebKit store, so it never opens.
if (!readFileSync(shell).includes(PRIVATE_STORE))
  fail(`${shell} predates captures kept apart from the user's window; capture a newer build`);

// The scripted core comes from the shared build cache, so once its arguments and shell pass, the
// capture holds the cache while it runs and another worktree cannot rebuild it underneath
// (`target-lock.mjs`).
const held = rerunHolding(
  fileURLToPath(import.meta.url),
  process.argv.slice(2),
  process.env,
  sharedTargetDir(root),
);
if (held !== null) process.exit(held);

const scriptedCore = join(targetDir(root), "release/examples/interface");
if (!existsSync(scriptedCore)) fail("Build the scripted core first; see the header.");

const scenario = `${options.scene}-${options.theme}`;
mkdirSync(options.out, { recursive: true });
const { state, close } = await serveScriptedCore(scriptedCore, ...CORES[options.core]);
const reportPath = join(state, "report.json");
const window = spawn(shell, [], {
  env: environment(
    {
      LERVO_SESSION_HOST_DIR: state,
      LERVO_ADE_MEASURE: scenario,
      LERVO_ADE_MEASURE_OUT: reportPath,
    },
    shell,
  ),
  stdio: ["ignore", "ignore", "pipe"],
});
// The end of what the shell wrote to stderr, which a failed capture shows.
let said = "";
window.stderr.on("data", (chunk) => {
  said = (said + chunk).slice(-4000);
});
const ended = once(window, "exit").then(() => {
  throw new Error("the shell ended before it reported");
});
let failure;
const captured = [];
try {
  await Promise.race([waitForFile(reportPath, REPORT_TIMEOUT_MS), ended]);
  const report = JSON.parse(readFileSync(reportPath, "utf8"));
  if (report.error !== undefined) throw new Error(`the scene failed: ${report.error}`);
  // The shell reads the store from the webview itself (`measure_store`), so a window opened in the
  // user's store is refused here even when the shell carries the mark.
  if (report.store !== PRIVATE_STORE)
    throw new Error(
      `the page keeps its state in a ${report.store ?? "unnamed"} store, not its own`,
    );
  if (report.appearance !== options.theme)
    throw new Error(`the window shows ${report.appearance}, not ${options.theme}`);
  await sleep(SETTLE_MS);
  const [number, ...others] = windowsOf(window.pid);
  if (number === undefined || others.length > 0)
    throw new Error(`expected one window of process ${window.pid}, found ${others.length + 1}`);
  for (let frame = 0; frame < frames; frame += 1) {
    if (frame > 0) await sleep(everyMs);
    const file = join(options.out, `${scenario}-${frame}.png`);
    execFileSync("screencapture", ["-x", "-o", "-l", String(number), file]);
    captured.push(file);
  }
  process.stdout.write(`${JSON.stringify({ scenario, window: number, report, captured })}\n`);
} catch (error) {
  failure = error;
} finally {
  window.kill("SIGTERM");
  await close();
}
if (failure !== undefined)
  fail(`capture failed: ${failure.message}${said === "" ? "" : `\nthe shell said:\n${said}`}`);

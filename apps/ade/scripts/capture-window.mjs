// Captures the installed ADE's real window in each capture scene, light and dark (ADE craft rules,
// 17), without the owner's window and without the system's appearance. For each scene and
// appearance it serves the scripted core of `session-host/examples/interface` in a fresh state
// directory, opens a copy of the shell with `LERVO_ADE_MEASURE=<scene>` and
// `LERVO_ADE_APPEARANCE`, waits for the page to report the window's number
// (`src/platform/measure/capture.ts`), and captures that window alone with `screencapture -l`.
//
// The shell is copied out of its bundle first and signed again ad hoc. Run inside `Lervo.app`, it
// would be the app the system knows as `dev.lervo.ade`, sharing the owner's WebKit storage;
// outside it, it keeps its own.
// It needs the scripted core's release build:
//
//   node scripts/with-shared-target.mjs cargo build --release --locked -p lervo-session-host --example interface
//
// Usage: node scripts/capture-window.mjs --out <directory> [--shell <path>] [scene...]
// `--shell` defaults to the installed `/Applications/Lervo.app/Contents/MacOS/Lervo`. A shell
// older than this harness ignores the scenes or the appearance; the run then fails, naming which.
// It opens a window on the screen for each capture, so run it while nobody is using the Mac.
import { execFileSync, spawn } from "node:child_process";
import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { environment, scriptedCorePath, waitForFile, withScriptedCore } from "./scripted-core.mjs";
import { sharedTargetDir } from "./shared-target.mjs";
import { rerunHolding } from "./target-lock.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const INSTALLED = "/Applications/Lervo.app/Contents/MacOS/Lervo";
/** The scenes `capture.ts` stages. */
const SCENES = ["capture-start", "capture-long-conversation"];
const APPEARANCES = ["light", "dark"];

/** The last lines of `path`, which the shell wrote. */
function tail(path) {
  return readFileSync(path, "utf8").trim().split("\n").slice(-8);
}

/** Opens `shell` over the core in `state` in `scene` and `appearance`, and captures its window. */
async function captureOne(shell, state, scene, appearance, out) {
  const report = join(state, "report.json");
  rmSync(report, { force: true });
  const log = join(state, "shell.log");
  const logFile = openSync(log, "w");
  const window = spawn(shell, [], {
    env: environment({
      LERVO_SESSION_HOST_DIR: state,
      LERVO_ADE_MEASURE: scene,
      LERVO_ADE_MEASURE_OUT: report,
      LERVO_ADE_APPEARANCE: appearance,
    }),
    stdio: ["ignore", logFile, logFile],
  });
  closeSync(logFile);
  try {
    // A shell that never reports, such as one that cannot reach the core, is named with the end
    // of what it printed, so the run says why instead of only that it waited.
    if (
      !(await waitForFile(report, 90_000).then(
        () => true,
        () => false,
      ))
    )
      return {
        scene,
        appearance,
        error: "no_report",
        exit: window.exitCode ?? window.signalCode,
        shell: tail(log),
      };
    const page = JSON.parse(readFileSync(report, "utf8"));
    if (page.error !== undefined) return { scene, appearance, error: page.error };
    if (page.appearance !== appearance)
      return { scene, appearance, error: `window_shows_${page.appearance ?? "no_appearance"}` };
    const file = join(out, `${scene}-${appearance}.png`);
    // `-o` leaves the window's shadow out; `-x` makes no sound.
    execFileSync("screencapture", ["-x", "-o", "-l", String(page.windowNumber), file]);
    return { scene, appearance, file };
  } finally {
    window.kill("SIGTERM");
  }
}

const { values, positionals } = parseArgs({
  options: { out: { type: "string" }, shell: { type: "string", default: INSTALLED } },
  allowPositionals: true,
});
if (values.out === undefined || process.platform !== "darwin") {
  process.stderr.write("Usage on macOS: node scripts/capture-window.mjs --out <directory> ...\n");
  process.exit(2);
}

// The scripted core is the shared build cache's release binary, so the run holds the cache
// (`target-lock.mjs`), as `measure-webview.mjs` does.
const held = rerunHolding(
  fileURLToPath(import.meta.url),
  process.argv.slice(2),
  process.env,
  sharedTargetDir(root),
);
if (held !== null) process.exit(held);

const scriptedCore = scriptedCorePath(root);
if (!existsSync(values.shell) || !existsSync(scriptedCore)) {
  process.stderr.write("Install the ADE and build the interface example first; see the header.\n");
  process.exit(2);
}
const out = resolve(values.out);
mkdirSync(out, { recursive: true });
const copy = mkdtempSync(join(tmpdir(), "lervo-capture-shell-"));
const shell = join(copy, "Lervo");
copyFileSync(values.shell, shell);
// The installed shell's signature seals its bundle, so the system kills a copy outside it. The
// copy is signed again ad hoc: the code is the installed code, only its signature is local.
execFileSync("codesign", ["--force", "--sign", "-", shell], { stdio: "ignore" });
const results = [];
try {
  for (const scene of positionals.length > 0 ? positionals : SCENES)
    for (const appearance of APPEARANCES) {
      process.stderr.write(`capturing ${scene} ${appearance}\n`);
      results.push(
        await withScriptedCore(scriptedCore, (state) =>
          captureOne(shell, state, scene, appearance, out),
        ),
      );
    }
} finally {
  rmSync(copy, { recursive: true, force: true });
}
process.stdout.write(`${JSON.stringify(results, null, 2)}\n`);
process.exit(results.some((result) => result.error !== undefined) ? 1 : 0);

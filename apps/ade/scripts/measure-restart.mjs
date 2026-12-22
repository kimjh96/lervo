// The restart into a newer installed build, in the real window (ADE performance, "Measurement";
// pli_6500794a). For each theme it serves the scripted core of `session-host/examples/interface`,
// builds a bundle around a program built without the conversation's chunk, and starts it through
// LaunchServices with the `chunk-restart` scenario. Once the window reports the failure line, it
// moves a complete program over the running one, as an install replaces a bundle, and waits for
// the window to press Restart and the relaunched window to report the conversation it shows.
//
// It needs the scripted core and two programs, each built with the preview identifier, so the run
// keeps its own WebKit storage:
//
//   node scripts/with-shared-target.mjs cargo build --release --locked -p lervo-session-host --example interface
//   node scripts/with-shared-target.mjs tauri build --no-bundle \
//     --config '{"identifier":"dev.lervo.ade.preview","productName":"Lervo Preview"}'
//   cp <shared target>/release/Lervo <complete>
//   rm dist/assets/WorkspaceConversation-*.js dist/assets/WorkspaceConversation-*.js.map
//   node scripts/with-shared-target.mjs tauri build --no-bundle --config \
//     '{"identifier":"dev.lervo.ade.preview","productName":"Lervo Preview","build":{"beforeBuildCommand":""}}'
//   cp <shared target>/release/Lervo <missing>
//
// Usage: node scripts/measure-restart.mjs <missing> <complete> [light|dark...] > results.json
// It opens a window on the screen for each theme, so run it while nobody is using the Mac. It
// exits 1 unless every relaunched window reports the conversation loaded.
import { execFileSync, spawn } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { sharedTargetDir, targetDir } from "./shared-target.mjs";
import { rerunHolding } from "./target-lock.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const scriptedCore = join(targetDir(root), "release/examples/interface");
const THEMES = ["light", "dark"];
/** The preview build's identity, apart from the installed app's, so the run keeps its own storage. */
const PREVIEW_NAME = "Lervo Preview";
const PREVIEW_IDENTIFIER = "dev.lervo.ade.preview";
const LSREGISTER =
  "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister";
// Seeding the scripted conversation takes a few seconds before the socket appears.
const CORE_WAIT_MS = 60_000;
const FIRST_REPORT_WAIT_MS = 120_000;
// The window presses Restart 20 seconds after it reports the failure (`chunk-restart.ts`).
const SECOND_REPORT_WAIT_MS = 90_000;

const sleep = (milliseconds) => new Promise((done) => setTimeout(done, milliseconds));

function environment() {
  // An enclosing agent session's markers would reach the scripted core's providers.
  return Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !/^(CLAUDE|CLAUDECODE|OTEL_)/u.test(name)),
  );
}

/** Waits until `ready()` answers something other than `undefined`, and returns it. */
async function waitFor(ready, limitMs) {
  const deadline = Date.now() + limitMs;
  for (;;) {
    const value = ready();
    if (value !== undefined) return value;
    if (Date.now() > deadline) return undefined;
    await sleep(250);
  }
}

/** The window's report once it names what the conversation showed. */
function report(path) {
  try {
    const page = JSON.parse(readFileSync(path, "utf8"));
    return page.view === undefined ? undefined : page;
  } catch {
    return undefined;
  }
}

/** The processes running a program of `app`. */
function running(app) {
  try {
    return execFileSync("pgrep", ["-f", `${app}/Contents/MacOS/`], { encoding: "utf8" })
      .split("\n")
      .filter(Boolean)
      .map(Number);
  } catch {
    return [];
  }
}

const escaped = (text) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** An `Info.plist` of string values, with `LSEnvironment` for the program LaunchServices starts. */
function propertyList(strings, launchEnvironment) {
  const pairs = (entries) =>
    Object.entries(entries)
      .map(([key, value]) => `<key>${escaped(key)}</key><string>${escaped(value)}</string>`)
      .join("");
  return `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>${pairs(strings)}<key>LSEnvironment</key><dict>${pairs(launchEnvironment)}</dict></dict></plist>
`;
}

async function measure(theme, missing, complete) {
  const scenario = `chunk-restart-${theme}`;
  const run = mkdtempSync(join(tmpdir(), "lervo-restart-"));
  const state = join(run, "state");
  mkdirSync(state);
  const out = join(run, "report.json");
  const app = join(run, `${PREVIEW_NAME}.app`);
  const program = join(app, "Contents/MacOS", PREVIEW_NAME);
  const core = spawn(scriptedCore, ["serve", state], { env: environment(), stdio: "ignore" });
  const result = { scenario, theme };
  try {
    const served = await waitFor(
      () =>
        readdirSync(state, { recursive: true }).some((name) => String(name).endsWith(".sock"))
          ? true
          : undefined,
      CORE_WAIT_MS,
    );
    if (served === undefined) return { ...result, error: "scripted_core_not_served" };
    mkdirSync(dirname(program), { recursive: true });
    copyFileSync(missing, program);
    copyFileSync(complete, join(run, "next"));
    writeFileSync(
      join(app, "Contents/Info.plist"),
      propertyList(
        {
          CFBundleExecutable: PREVIEW_NAME,
          CFBundleIdentifier: PREVIEW_IDENTIFIER,
          CFBundleName: PREVIEW_NAME,
          CFBundlePackageType: "APPL",
          CFBundleShortVersionString: "0.0.0",
          CFBundleVersion: "0",
        },
        { LERVO_SESSION_HOST_DIR: state, LERVO_ADE_MEASURE: scenario, LERVO_ADE_MEASURE_OUT: out },
      ),
    );
    // `-g` leaves focus with the app in front, as the measured launch itself does.
    execFileSync("/usr/bin/open", ["-g", "-n", app]);
    const first = await waitFor(() => report(out), FIRST_REPORT_WAIT_MS);
    const [firstPid] = running(app);
    result.first = first ?? "absent";
    if (first?.view !== "failed" || firstPid === undefined) return result;
    rmSync(out);
    renameSync(join(run, "next"), program);
    const second = await waitFor(() => report(out), SECOND_REPORT_WAIT_MS);
    result.second = second ?? "absent";
    result.relaunched = running(app).some((pid) => pid !== firstPid);
    result.firstExited = !running(app).includes(firstPid);
    return result;
  } finally {
    for (const pid of running(app)) {
      try {
        process.kill(pid);
      } catch {
        // It ended on its own.
      }
    }
    core.kill();
    try {
      execFileSync(LSREGISTER, ["-u", app], { stdio: "ignore" });
    } catch {
      // A bundle LaunchServices never registered has nothing to remove.
    }
    rmSync(run, { recursive: true, force: true });
  }
}

// The run serves the shared build cache's scripted core, so it holds the cache while it runs
// (`target-lock.mjs`).
const held = rerunHolding(
  fileURLToPath(import.meta.url),
  process.argv.slice(2),
  process.env,
  sharedTargetDir(root),
);
if (held !== null) process.exit(held);

const [missing, complete, ...asked] = process.argv.slice(2);
if (missing === undefined || complete === undefined || !existsSync(scriptedCore)) {
  process.stderr.write(
    "Give the program without the conversation's chunk and the complete one, and build the interface example first; see the header.\n",
  );
  process.exit(2);
}
const results = [];
for (const theme of asked.length > 0 ? asked : THEMES) {
  process.stderr.write(`measuring chunk-restart-${theme}\n`);
  results.push(await measure(theme, resolve(missing), resolve(complete)));
}
const passed = results.every((result) => result.second?.view === "loaded" && result.relaunched);
process.stdout.write(`${JSON.stringify({ results, passed }, null, 2)}\n`);
process.exit(passed ? 0 : 1);

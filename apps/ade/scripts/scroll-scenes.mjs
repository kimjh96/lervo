// Runs the owner's scroll scenes in the ADE's real window over the scripted core, captures the
// rows as they were painted, and writes what each part's frames show (ADE motion, "Conversation
// scroll"). The scenes are `src/platform/measure/scroll/scenes.ts`, the capture
// `capture-strips.swift`, the judgment `scroll-shots.mjs`.
//
// The window opens on the screen, so a run waits until nobody has touched the Mac for a while, and
// closes at once when somebody does; that group then runs again later. A run already captured in
// the directory is kept, so a stopped command goes on where it was. A group whose frames cannot tell
// about some part is captured again, up to `RUNS` times; every run counts (`together`).
//
// Usage: node scripts/scroll-scenes.mjs --shell <path> --core <path> --out <directory>
//          --revision <what the shell was built from> [--group scroll-read ...]
//          [--theme light ...] [--idle-seconds 180]
// `--core` is the scripted core (`capture-window.mjs`). It needs Screen Recording permission.
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";

import { keepsStoreApart, PRIVATE_STORE, windowsOf } from "./real-window.mjs";
import { environment, serveScriptedCore, sleep } from "./scripted-core.mjs";
import { judge, readReport, together } from "./scroll-shots.mjs";
import { readShot } from "./shot-rows.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const GROUPS = [
  "scroll-end-long",
  "scroll-end-short",
  "scroll-read",
  "scroll-pages",
  "scroll-late",
  "scroll-open",
  "scroll-shape",
];
/** The group whose core answers late: it is stopped and let run in turn. */
const LATE = "scroll-late";
const LATE_STOPPED_MS = 400;
const LATE_RUNS_MS = 100;
const THEMES = ["light", "dark"];
const GROUP_LIMIT_MS = 300_000;
/** A group that fails this often is left unknown. */
const ATTEMPTS = 3;
/** How often a group is captured while some part of it is unknown. */
const RUNS = 3;

const { values: options } = parseArgs({
  options: {
    shell: { type: "string" },
    core: { type: "string" },
    out: { type: "string" },
    revision: { type: "string" },
    group: { type: "string", multiple: true, default: GROUPS },
    theme: { type: "string", multiple: true, default: THEMES },
    "idle-seconds": { type: "string", default: "180" },
  },
});

function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exit(2);
}

const { shell, core, out, revision } = options;
const idleSeconds = Number(options["idle-seconds"]);
if ([shell, core, out].some((path) => path === undefined || !isAbsolute(path)))
  fail("--shell, --core and --out must be absolute paths");
if (revision === undefined) fail("--revision must say what the shell was built from");
if (!options.group.every((name) => GROUPS.includes(name))) fail(`groups: ${GROUPS.join(" ")}`);
if (!options.theme.every((name) => THEMES.includes(name))) fail("--theme must be light or dark");
if (!(idleSeconds >= 0)) fail("bad --idle-seconds");
if (!keepsStoreApart(shell)) fail(`${shell} would open the page in the user's own store`);

/** Seconds since somebody last touched the Mac. The scenes' own wheel does not count as a touch. */
function idleFor() {
  const read = execFileSync("ioreg", ["-c", "IOHIDSystem", "-r", "-d", "1", "-k", "HIDIdleTime"], {
    encoding: "utf8",
  });
  const found = /"HIDIdleTime" = (\d+)/u.exec(read)?.[1];
  // An unread time counts as a touch, so an unknown never opens a window over somebody's work.
  return found === undefined ? 0 : Number(found) / 1e9;
}

class Touched extends Error {}

/** Waits for the report to pass `ready`, giving the window up when somebody touches the Mac. */
async function report(path, since, ready) {
  for (;;) {
    let read = null;
    try {
      read = JSON.parse(readFileSync(path, "utf8"));
    } catch {
      // Not written yet, or half written; the next look reads it.
    }
    if (read?.error !== undefined) throw new Error(read.error);
    if (read !== null && ready(read)) return read;
    const passed = (Date.now() - since) / 1000;
    if (idleSeconds > 0 && idleFor() < passed) throw new Touched();
    if (passed * 1000 > GROUP_LIMIT_MS) throw new Error("the group did not end");
    await sleep(100);
  }
}

/** Stops the scripted core and lets it run in turn, so its answers come late, until `end`. */
function answerLate(pid) {
  let ended = false;
  const turns = (async () => {
    while (!ended) {
      process.kill(pid, "SIGSTOP");
      await sleep(LATE_STOPPED_MS);
      process.kill(pid, "SIGCONT");
      await sleep(LATE_RUNS_MS);
    }
  })();
  return async () => {
    ended = true;
    await turns;
  };
}

async function run(group, theme, directory, capturer) {
  rmSync(directory, { recursive: true, force: true });
  const pictures = join(directory, "pictures");
  mkdirSync(pictures, { recursive: true });
  const shotsPath = join(directory, "shots.jsonl");
  const served = await serveScriptedCore(core);
  const reportPath = join(served.state, "report.json");
  const since = Date.now();
  // The display stays on while the window is captured.
  const awake = spawn("caffeinate", ["-d", "-u", "-t", String(GROUP_LIMIT_MS / 1000)]);
  const window = spawn(shell, [], {
    env: environment({
      LERVO_SESSION_HOST_DIR: served.state,
      LERVO_ADE_MEASURE: `${group}-${theme}`,
      LERVO_ADE_MEASURE_OUT: reportPath,
    }),
    stdio: "ignore",
  });
  let capture = null;
  let prompt = async () => {};
  try {
    const staged = await report(reportPath, since, (read) => read.stage === "recording");
    const [number, ...others] = windowsOf(window.pid);
    if (number === undefined || others.length > 0) throw new Error("expected one window");
    capture = spawn(
      capturer,
      [number, staged.stripLeft, staged.stripPx, staged.segmentPx, shotsPath, pictures].map(String),
      { stdio: ["pipe", "ignore", "inherit"] },
    );
    if (group === LATE) prompt = answerLate(served.pid);
    const ended = await report(reportPath, since, (read) => read.parts !== undefined);
    if (ended.store !== PRIVATE_STORE) throw new Error(`the page kept a ${ended.store} store`);
    const { dockId } = staged;
    writeFileSync(join(directory, "report.json"), JSON.stringify({ ...ended, dockId }));
  } finally {
    await prompt();
    capture?.stdin.end();
    window.kill("SIGTERM");
    awake.kill("SIGTERM");
    await served.close();
  }
}

/** Judges a captured group again from its files. */
function judged(directory) {
  const written = JSON.parse(readFileSync(join(directory, "report.json"), "utf8"));
  const { parts, samples, wheel } = readReport(written);
  // Without it every shot would read the dock as one more row.
  if (written.dockId === undefined) throw new Error(`${directory} does not name the dock's strip`);
  const shots = readFileSync(join(directory, "shots.jsonl"), "utf8")
    .split("\n")
    .flatMap((line) => {
      try {
        return [readShot(JSON.parse(line), written.dockId)];
      } catch {
        // The capture ends in the middle of its last line.
        return [];
      }
    });
  return parts.map((part) => judge(part, shots, samples, wheel));
}

mkdirSync(out, { recursive: true });
const capturer = join(resolve(out), "capture-strips");
execFileSync("swiftc", ["-O", "-o", capturer, join(here, "capture-strips.swift")]);

/** Captures one run of a group, waiting for a quiet Mac. Returns why it could not, or null. */
async function captured(group, theme, directory) {
  let failures = 0;
  let why = null;
  while (!existsSync(join(directory, "report.json"))) {
    if (failures === ATTEMPTS) return why;
    while (idleFor() < idleSeconds) await sleep(5_000);
    process.stderr.write(`${new Date().toISOString()} ${directory}\n`);
    try {
      await run(group, theme, directory, capturer);
    } catch (error) {
      why = error instanceof Touched ? "somebody used the Mac" : error.message;
      process.stderr.write(`  stopped: ${why}\n`);
      if (!(error instanceof Touched)) failures += 1;
    }
  }
  return null;
}

const results = [];
for (const theme of options.theme)
  for (const group of options.group) {
    const runs = [];
    let parts = [];
    let unknown;
    do {
      const directory = join(out, `${group}-${theme}-${String(runs.length + 1)}`);
      unknown = await captured(group, theme, directory);
      if (unknown !== null) break;
      runs.push(judged(directory));
      parts = runs[0].map((_, at) => together(runs.map((found) => found[at])));
    } while (runs.length < RUNS && parts.some((part) => part.verdict === "unknown"));
    results.push({ group, theme, ...(unknown === null ? {} : { unknown }), parts });
    writeFileSync(join(out, "result.json"), JSON.stringify({ revision, results }, null, 2));
    for (const part of parts)
      process.stdout.write(
        `${theme} ${group} ${String(part.scene)} ${part.part}: ${part.verdict} ${JSON.stringify(part.runs)}\n`,
      );
    if (unknown !== null) process.stdout.write(`${theme} ${group}: unknown, ${unknown}\n`);
  }

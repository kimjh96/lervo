// The ADE release gate's real-app check (ADE performance, "Measurement"; pli_27453b6f). It builds
// the interface, the release shell, and the scripted core, opens the release shell's own window
// over the scripted core's 100,000-item conversation in light and in dark, and fails unless the
// header and the reply card stand in the window, the log scrolls, and the card takes typing. It
// then lets one long reply grow there for 45 seconds, and fails when the web process's memory goes
// over its ceiling (pli_2e6bc861). ADE 0.22.1 was installed without opening the real app, and its
// long conversation neither scrolled nor took typing. Install an ADE build only after this passes
// on its commit. It opens windows on the screen and needs a Mac, so CI does not run it. Its windows
// open behind the app a person is using and draw while that app covers them, so it asks nobody for
// a free screen (pli_38cafb8e).
//
//   pnpm --filter @lervo/ade check:real-app
import { spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { GATE_SCENARIOS, judgeRealApp } from "./real-app-gate.mjs";
import { sharedTargetDir } from "./shared-target.mjs";
import { rerunHolding } from "./target-lock.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const shared = join(root, "scripts/with-shared-target.mjs");

// The whole check holds the shared build cache, so what it measures is what it built: between
// steps that each took the lock, another worktree's build could replace `release/Lervo` (Orin on
// #1185). The steps inside run at once, since they already hold it.
const held = rerunHolding(
  fileURLToPath(import.meta.url),
  process.argv.slice(2),
  process.env,
  sharedTargetDir(root),
);
if (held !== null) process.exit(held);

/** Runs one build step in the ADE package, and stops the check when it fails. */
function step(command, args) {
  process.stderr.write(`$ ${[command, ...args].join(" ")}\n`);
  const run = spawnSync(command, args, { cwd: root, stdio: ["ignore", "inherit", "inherit"] });
  if (run.status !== 0) {
    process.stderr.write(`real-app check: ${command} failed (${run.status ?? run.signal}).\n`);
    process.exit(1);
  }
}

step("pnpm", ["build"]);
step(process.execPath, [
  shared,
  "cargo",
  "build",
  "--release",
  "--locked",
  "-p",
  "lervo-session-host",
  "--example",
  "interface",
]);
step(process.execPath, [
  shared,
  "cargo",
  "build",
  "--release",
  "--locked",
  "-p",
  "lervo-ade",
  "--features",
  "tauri/custom-protocol",
]);
const measured = spawnSync(
  process.execPath,
  [join(root, "scripts/measure-webview.mjs"), ...GATE_SCENARIOS],
  { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], maxBuffer: 16 << 20 },
);
/** The measurement's report, or null when it printed none, which the gate fails. */
function reportOf(stdout) {
  try {
    return JSON.parse(stdout);
  } catch {
    return null;
  }
}
const report = reportOf(measured.stdout);
const { passed, lines } = judgeRealApp(report);
for (const line of lines) process.stdout.write(`${line}\n`);
if (report === null)
  process.stdout.write(
    `the measurement printed no report (exit ${measured.status ?? measured.signal}); its error is above\n`,
  );
const ended = passed && measured.status === 0;
process.stdout.write(`real-app check: ${ended ? "passed" : "FAILED"}\n`);
process.exitCode = ended ? 0 : 1;

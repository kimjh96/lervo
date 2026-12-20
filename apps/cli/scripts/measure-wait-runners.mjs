#!/usr/bin/env node
// Measures the memory of run waits' runners that run at once (pli_0a33418a), against the bound in
// `wait-runner-budget.mjs`. It starts `--count` runners from the CLI entry `--entry`, each with a
// program that sleeps, the way `lervo work wait --run` starts one, reads each runner's footprint once
// all have started, and then stops them all. It writes no work record: the runners' requests live
// in a temporary directory, so their ends find no record and change nothing.
//
//   node apps/cli/scripts/measure-wait-runners.mjs --entry <path to dist/bin.js> [--count 30]
//
// The footprint is macOS `footprint`'s, which counts compressed and swapped pages too; elsewhere it
// is the resident size `ps` reports, and the answer says which.
import { execFileSync, spawn } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { WAIT_RUNNER_FOOTPRINT_MAXIMUM_BYTES } from "./wait-runner-budget.mjs";

const { values } = parseArgs({
  options: { entry: { type: "string" }, count: { type: "string", default: "30" } },
});
if (values.entry === undefined) throw new Error("Name the CLI entry with --entry <path>.");
const count = Number(values.count);
if (!Number.isInteger(count) || count < 1 || count > 200) throw new Error("--count is 1 to 200.");

const MIB = 1024 * 1024;
const START_MS = 30_000;

/** One runner's footprint in bytes, and how it was read; null when neither tool could say. */
function footprintOf(pid) {
  if (process.platform === "darwin") {
    try {
      const text = execFileSync("footprint", ["-p", String(pid)], { encoding: "utf8" });
      const match = /Footprint:\s+([\d.]+)\s+(KB|MB|GB)/u.exec(text);
      if (match !== null) {
        const unit = { KB: 1024, MB: MIB, GB: 1024 * MIB }[match[2]];
        return { bytes: Math.round(Number(match[1]) * unit), by: "footprint" };
      }
    } catch {
      // Read the resident size below.
    }
  }
  try {
    const kib = Number(execFileSync("ps", ["-o", "rss=", "-p", String(pid)], { encoding: "utf8" }));
    return Number.isFinite(kib) && kib > 0 ? { bytes: kib * 1024, by: "rss" } : null;
  } catch {
    return null;
  }
}

/** Starts one runner and answers its process once it says `started`. */
async function startOne(root, index) {
  const directory = join(
    root,
    "work-waits",
    `pli_${String(index).padStart(24, "0")}-${Date.now()}`,
  );
  await mkdir(directory, { recursive: true });
  const now = Date.now();
  await writeFile(
    join(directory, "request.json"),
    JSON.stringify({
      itemId: `pli_${String(index).padStart(24, "0")}`,
      since: new Date(now).toISOString(),
      until: new Date(now + 3_600_000).toISOString(),
      program: ["sleep", "3600"],
      cwd: root,
      root,
      host: { host: "unknown", boot: "unknown", pidNamespace: "" },
    }),
  );
  const child = spawn(process.execPath, [values.entry, "work", "wait-runner", directory], {
    cwd: root,
    detached: true,
    stdio: ["ignore", "pipe", "ignore"],
    env: { ...process.env, LERVO_BACKGROUND: "1", LERVO_CLI_ENTRY: values.entry },
  });
  const line = await new Promise((resolve) => {
    let said = "";
    const timer = setTimeout(() => resolve("silent"), START_MS);
    child.once("exit", () => resolve(said.split("\n")[0] || "ended"));
    child.stdout.on("data", (chunk) => {
      said += chunk.toString("utf8");
      if (said.includes("\n")) {
        clearTimeout(timer);
        resolve(said.split("\n")[0]);
      }
    });
  });
  child.stdout.destroy();
  child.unref();
  return { pid: child.pid, line };
}

const root = await mkdtemp(join(tmpdir(), "lervo-wait-runners-"));
const runners = [];
try {
  for (let index = 0; index < count; index += 1) runners.push(await startOne(root, index));
  const unstarted = runners.filter(({ line }) => line !== "started");
  // Let each runner settle after its start before it is read.
  await new Promise((resolve) => setTimeout(resolve, 3_000));
  const readings = runners
    .filter(({ line }) => line === "started")
    .map(({ pid }) => footprintOf(pid));
  const known = readings.filter((reading) => reading !== null);
  const sizes = known.map(({ bytes }) => bytes).sort((a, b) => a - b);
  const total = sizes.reduce((sum, bytes) => sum + bytes, 0);
  const over = sizes.filter((bytes) => bytes > WAIT_RUNNER_FOOTPRINT_MAXIMUM_BYTES).length;
  const answer = {
    entry: values.entry,
    asked: count,
    started: runners.length - unstarted.length,
    unstarted: unstarted.map(({ line }) => line),
    read: known.length,
    unknown: readings.length - known.length,
    by: [...new Set(known.map(({ by }) => by))],
    totalMiB: Number((total / MIB).toFixed(1)),
    meanMiB: sizes.length === 0 ? null : Number((total / sizes.length / MIB).toFixed(1)),
    maximumMiB: sizes.length === 0 ? null : Number((sizes.at(-1) / MIB).toFixed(1)),
    boundMiB: WAIT_RUNNER_FOOTPRINT_MAXIMUM_BYTES / MIB,
    overBound: over,
  };
  process.stdout.write(`${JSON.stringify(answer, null, 2)}\n`);
  process.exitCode = unstarted.length > 0 || answer.unknown > 0 || over > 0 ? 1 : 0;
} finally {
  // Each runner ends its program's group on SIGTERM, as when the core stops a wait nobody holds.
  for (const { pid } of runners) {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      // It ended already.
    }
  }
  await new Promise((resolve) => setTimeout(resolve, 2_000));
  await rm(root, { recursive: true, force: true });
}

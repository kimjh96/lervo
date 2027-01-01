// Runs commands and test files in a checkout.
import { spawn } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { relative } from "node:path";
import {
  ALONE_LIMIT_S,
  OUTPUT_KEPT,
  REASON_KEPT,
  ROUNDS,
  TEST_CONFIGURATION,
} from "./settings.mjs";

/** Runs a command; `cut` says that its time ran out. */
export function command(cwd, name, args, limit) {
  return new Promise((done) => {
    const child = spawn(name, args, {
      cwd,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let text = "";
    const keep = (data) => {
      text = (text + data).slice(-OUTPUT_KEPT);
    };
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    let cut = false;
    const timer = setTimeout(() => {
      cut = true;
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        // It ended by itself.
      }
    }, limit * 1000);
    child.on("close", (code) => {
      clearTimeout(timer);
      done({ code, cut, text });
    });
  });
}

/**
 * One run of `files`: `Map<file, { state, why }>` with `pass`, `fail`, `hang` or `none`. `report`: where
 * Vitest may write its result; `limit` in seconds.
 */
export async function runTests(root, files, { report, limit, workers }) {
  const args = ["exec", "vitest", "run", `--maxWorkers=${workers}`];
  args.push(`--config=${TEST_CONFIGURATION}`, "--reporter=json");
  args.push(`--outputFile=${report}`, ...files);
  const { cut, text } = await command(root, "pnpm", args, limit);
  const found = new Map();
  if (!cut && existsSync(report))
    for (const result of JSON.parse(readFileSync(report, "utf8")).testResults) {
      const failed = result.assertionResults.find(({ status }) => status === "failed");
      const ran = result.assertionResults.some(({ status }) => status === "passed");
      const passed = result.status === "passed" && failed === undefined;
      const why = failed
        ? `${failed.fullName}: ${failed.failureMessages?.[0] ?? ""}`
        : (result.message ?? "");
      found.set(relative(root, result.name), {
        state: passed ? (ran ? "pass" : "none") : "fail",
        why: why.slice(0, REASON_KEPT),
      });
    }
  rmSync(report, { force: true });
  if (found.size === 0 && files.length > 1) {
    const alone = { report, workers, limit: Math.min(limit, ALONE_LIMIT_S) };
    const each = new Map();
    for (const file of files)
      for (const entry of await runTests(root, [file], alone)) each.set(...entry);
    return each;
  }
  const missing = { state: cut ? "hang" : "fail", why: text.slice(-REASON_KEPT) };
  return new Map(files.map((file) => [file, found.get(file) ?? missing]));
}

/** Runs `files` up to `ROUNDS` times and names those that failed each time. */
export async function failingThrice(root, files, options) {
  const states = Object.fromEntries(files.map((file) => [file, []]));
  const why = {};
  let left = files;
  for (let round = 0; round < ROUNDS && left.length > 0; round++) {
    for (const [file, result] of await runTests(root, left, options)) {
      states[file].push(result.state);
      if (result.state !== "pass") why[file] ??= result.why;
    }
    left = left.filter((file) => ["fail", "hang"].includes(states[file].at(-1)));
  }
  return { states, why, failing: left };
}

export async function passingThrice(root, files, options) {
  const states = Object.fromEntries(files.map((file) => [file, []]));
  for (let round = 0; round < ROUNDS && files.length > 0; round++)
    for (const [file, { state }] of await runTests(root, files, options)) states[file].push(state);
  return states;
}

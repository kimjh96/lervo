// Shared by the tools of the trial: runs test files, and reads the record of the base's whole run.
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { relative, resolve } from "node:path";

export const hash = (...parts) =>
  createHash("sha256")
    .update(["planted-300", ...parts].join("\0"))
    .digest("hex");

/** Runs a command; `cut` says that its time ran out. */
export function command(cwd, name, args, limit, env = process.env) {
  return new Promise((done) => {
    const child = spawn(name, args, {
      cwd,
      env,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let text = "";
    const keep = (data) => {
      text = (text + data).slice(-3000);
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

/** `Map<file, { state, why }>` with `pass`, `fail`, `hang` or `none`, of one run of `files`. */
export async function runTests(root, files, { limit = 420, workers = 2 } = {}) {
  const json = resolve(tmpdir(), `planted-${randomUUID()}.json`);
  const args = ["exec", "vitest", "run", `--maxWorkers=${workers}`];
  args.push("--config=scripts/quality/ci-vitest.config.mjs", "--reporter=json");
  args.push(`--outputFile=${json}`, ...files);
  const { cut, text } = await command(root, "pnpm", args, limit);
  const found = new Map();
  if (!cut && existsSync(json))
    for (const result of JSON.parse(readFileSync(json, "utf8")).testResults) {
      const failed = result.assertionResults.find(({ status }) => status === "failed");
      const ran = result.assertionResults.some(({ status }) => status === "passed");
      const passed = result.status === "passed" && failed === undefined;
      const why = failed
        ? `${failed.fullName}: ${failed.failureMessages?.[0] ?? ""}`
        : (result.message ?? "");
      found.set(relative(root, result.name), {
        state: passed ? (ran ? "pass" : "none") : "fail",
        why: why.slice(0, 300),
      });
    }
  rmSync(json, { force: true });
  if (found.size === 0 && files.length > 1) {
    const alone = new Map();
    for (const file of files)
      for (const entry of await runTests(root, [file], { limit: Math.min(limit, 240), workers }))
        alone.set(...entry);
    return alone;
  }
  const missing = { state: cut ? "hang" : "fail", why: text.slice(-300) };
  return new Map(files.map((file) => [file, found.get(file) ?? missing]));
}

/** Runs `files` up to three times and names those that failed each time. */
export async function failingThrice(root, files, options) {
  const states = Object.fromEntries(files.map((file) => [file, []]));
  const why = {};
  let left = files;
  for (let round = 0; round < 3 && left.length > 0; round++) {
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
  for (let round = 0; round < 3 && files.length > 0; round++)
    for (const [file, { state }] of await runTests(root, files, options)) states[file].push(state);
  return states;
}

/** The comparison of `tools` over the record in `base`. */
export async function readRecord(tools, root, base) {
  const load = (name) => import(resolve(tools, "scripts/quality/lib", `${name}.mjs`));
  const { readProofs } = await load("ci-proof-tries");
  const { readProofRecords } = await load("ci-proof-record");
  const { readCiTestLedgers } = await load("ci-test-ledger-runs");
  const { createProofComparison } = await load("ci-proof-comparison");
  const { compareTrees } = await load("ci-proof-trees");
  const { workspaceEntries } = await load("ci-proof-modules");
  const { readVitestAliases } = await load("ci-proof-vite");
  const { workspaceBuilders } = await load("ci-proof-build");
  const functions = await readProofRecords(base);
  const shards = (await readCiTestLedgers(base)).map((ledger) => readProofs(ledger, functions));
  const entries = async () => workspaceEntries(await readVitestAliases(root), root);
  return {
    shards,
    entries: await entries(),
    builders: () => workspaceBuilders(root),
    /** `{ holds, marks, blind }` of one tree; `blind` asks again with the functions of a module gone. */
    judge({ before, after, entries: names, builders, blind }) {
      const trees = compareTrees(root, before, after);
      const marks = {};
      const unseen = [];
      let holds = 0;
      for (const { outputs, proofs } of shards) {
        const comparison = createProofComparison({ trees, outputs, entries: names, builders });
        const ended = (proof) => comparison.endedBy({ ...proof, environmentChanged: null });
        for (const proof of proofs.values()) {
          if (proof.modules === null) marks[proof.file] = ["UNRECORDED"];
          else if (proof.result !== "passed") marks[proof.file] = [`BASE_${proof.result}`];
          else {
            const reasons = ended(proof).map(({ reason }) => reason);
            if (reasons.length > 0) marks[proof.file] = reasons;
            else holds++;
            if (!blind?.tests.includes(proof.file) || !proof.modules.has(blind.file)) continue;
            const none = Array.isArray(proof.modules.get(blind.file)) ? [] : new Set();
            const modules = new Map(proof.modules).set(blind.file, none);
            if (ended({ ...proof, modules }).length === 0) unseen.push(proof.file);
          }
        }
      }
      return { changed: trees.changed, holds, marks, blind: unseen };
    },
  };
}

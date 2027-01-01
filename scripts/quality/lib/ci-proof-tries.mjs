// The trees that run failed test files again (ADR-1183, step 3): which ones a sweep asks for, one
// of them run in its own job, and what came of it.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { mergeExactly } from "../ci-current-merge.mjs";
import {
  PROOF_RECORDING_SWITCH,
  PROOF_RECORD_DIRECTORY,
  readProofRecords,
} from "./ci-proof-record.mjs";
import { commitHere } from "./ci-proof-git.mjs";
import { TIMES } from "./ci-proof-verdict.mjs";
import { CI_TEST_LEDGER_DIRECTORY } from "./ci-test-ledger-artifacts.mjs";
import { CI_TEST_LEDGER_FOLDER } from "./ci-test-ledger-output.mjs";
import { readCiTestLedgerFiles } from "./ci-test-ledger-read.mjs";

/** Jobs of one sweep. Two run at a time beside the checks that people wait for. */
export const MAXIMUM_TREES = 16;
/** How many sweeps ask for a tree whose job left no result. */
export const MAXIMUM_ASKED = 2;
/** Three runs of the slowest test file take about 15 minutes. */
const LIMIT_MS = 20 * 60_000;
/** As many as a shard of the checks has, so a test meets the load it failed under. */
const WORKERS = "--maxWorkers=2";
const CONFIGURATION = "--config=scripts/quality/ci-vitest.config.mjs";
const RECORDER = "scripts/quality/lib/ci-proof-recorder.mjs";
const RESULT = "try.json";

/** Why a tree ran nothing. */
export const TRY_FAILED = {
  recorderMissing: "recorder_missing",
  otherTree: "tree_differs",
  cutOff: "cut_off",
};

const isOpen = ({ asked = 0, failed, unknown }) =>
  unknown === undefined && failed === undefined && asked < MAXIMUM_ASKED;

/**
 * The trees to run for the failures that have no result yet, oldest first: `[{ revision, tree,
 * parents, files }]`. A failure is asked for whole or not at all.
 */
export function treesToTry(entries) {
  const trees = new Map();
  const asked = [];
  for (const entry of entries.filter(isOpen)) {
    const needed = [entry, ...entry.passes];
    const added = new Set(needed.map(({ tree }) => tree).filter((tree) => !trees.has(tree)));
    if (trees.size + added.size > MAXIMUM_TREES) break;
    for (const { revision, tree, parents } of needed) {
      if (!trees.has(tree)) trees.set(tree, { revision, tree, parents, files: new Set() });
      trees.get(tree).files.add(entry.file);
    }
    asked.push(entry.id);
  }
  return { asked, trees: [...trees.values()].map((each) => ({ ...each, files: [...each.files] })) };
}

/** Puts the tree of a try in the checkout: the commit itself, or the merge CI made of its parents. */
export function checkOutTree({ git, revision, tree, parents }) {
  const fetch = (commit) => git(["fetch", "--quiet", "--no-tags", "origin", commit]);
  if (commitHere(git, revision)) git(["checkout", "--quiet", "--detach", revision]);
  else {
    const [base, head] = parents;
    for (const commit of [base, head]) fetch(commit);
    mergeExactly(head, base, git);
  }
  return git(["rev-parse", "HEAD^{tree}"]) === tree;
}

const save = (directory, result) =>
  writeFile(resolve(directory, RESULT), `${JSON.stringify(result)}\n`);

/** Says in `directory` why this tree ran nothing, until `runTries` has something better to say. */
export async function refuseTry(directory, tree, code) {
  await mkdir(directory, { recursive: true });
  await save(directory, { tree, code });
}

/** Runs `files` in the checkout `TIMES` times, each with its own ledger and function record. */
export async function runTries({ root, directory, tree, files, run = spawnSync }) {
  if (!existsSync(resolve(root, RECORDER)))
    return refuseTry(directory, tree, TRY_FAILED.recorderMissing);
  // A job that ends before the last line says that it was cut off.
  await refuseTry(directory, tree, TRY_FAILED.cutOff);
  const present = files.filter((file) => existsSync(resolve(root, file)));
  for (let time = 1; time <= TIMES && present.length > 0; time += 1)
    run("pnpm", ["exec", "vitest", "run", WORKERS, CONFIGURATION, ...present], {
      cwd: root,
      env: {
        ...process.env,
        [CI_TEST_LEDGER_DIRECTORY]: resolve(directory, String(time)),
        [PROOF_RECORDING_SWITCH]: "on",
      },
      stdio: "inherit",
      timeout: LIMIT_MS,
    });
  await save(directory, { tree });
}

const LEDGER_NAME = /^ledger-shard-\d+-of-\d+\.json$/u;

/** What a proof, or the global setup of its run, names by path beside its modules and listings. */
export const PATH_LISTS = ["inputs", "read", "trees", "absent", "dependencies"];

/** One of the runs of a tree: each file's outcome, and what a proof of it holds. */
async function readOneRun(directory) {
  const ledgerDirectory = resolve(directory, CI_TEST_LEDGER_FOLDER);
  if (!existsSync(ledgerDirectory)) return null;
  const name = (await readdir(ledgerDirectory)).find((each) => LEDGER_NAME.test(each));
  if (name === undefined) return null;
  const ledger = JSON.parse(await readFile(resolve(ledgerDirectory, name), "utf8"));
  const functions = existsSync(resolve(directory, PROOF_RECORD_DIRECTORY))
    ? await readProofRecords(resolve(directory, PROOF_RECORD_DIRECTORY))
    : new Map();
  return readProofs(ledger, functions);
}

/** `{ outputs, setup, proofs }` of a ledger and its function record, as `createProofComparison` takes them. */
export function readProofs(ledger, functions) {
  const path = (id) => ledger.paths[id];
  const files = readCiTestLedgerFiles(ledger);
  const setup = ledger.setup ?? null;
  return {
    setup: setup && {
      ...Object.fromEntries(PATH_LISTS.map((list) => [list, setup[list].map(path)])),
      listings: setup.listings.map(([id, kind]) => [path(id), kind]),
      uncacheableReasons: setup.uncacheableReasons,
    },
    outputs: new Map(
      ledger.buildOutputs.map(({ output, sources }) => [path(output), sources.map(path)]),
    ),
    proofs: new Map(
      files.map((file, index) => [
        file.file,
        {
          ...file,
          failures: ledger.files[index].failures ?? [],
          read: (ledger.files[index].read ?? []).map(path),
          modules: functions.get(file.file) ?? null,
        },
      ]),
    ),
  };
}

/** What the jobs left below `directory`: `Map<tree, { code } | { runs }>`. */
export async function readTries(directory) {
  const tries = new Map();
  if (!existsSync(directory)) return tries;
  for (const name of await readdir(directory)) {
    const own = resolve(directory, name);
    if (!existsSync(resolve(own, RESULT))) continue;
    const { tree, code } = JSON.parse(await readFile(resolve(own, RESULT), "utf8"));
    if (code !== undefined) {
      tries.set(tree, { code });
      continue;
    }
    const runs = [];
    for (let time = 1; time <= TIMES; time += 1) {
      const one = await readOneRun(resolve(own, String(time)));
      if (one !== null) runs.push(one);
    }
    tries.set(tree, { runs });
  }
  return tries;
}

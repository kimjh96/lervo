import { execFileSync } from "node:child_process";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { relative, resolve } from "node:path";

import { readBundleMetafile, readSchemaValidatorManifest } from "./ci-test-build-output-map.mjs";
import { createCiTestLedger } from "./ci-test-ledger.mjs";
import {
  computeCiTestToolchainDigest,
  observeCiTestToolchain,
} from "./ci-test-toolchain-digest.mjs";

/**
 * Writes one shard's test input ledger (ADR-0565) from its per-file results and the process
 * spool. The Vitest reporter writes the full ledger when the run ends. When a cancelled shard
 * never reached that point, the salvage step writes a partial ledger from what the reporter
 * recorded while the run went on: the shard's start (its toolchain digest G) and one result line
 * per finished file. The ledger stays bounded; beyond the byte limit it keeps results and reasons
 * and drops the per-file path lists.
 */
const maximumLedgerBytes = 32 * 1024 * 1024;
const BUNDLE_METAFILE = "apps/cli/dist/bin.metafile.json";
const SCHEMA_VALIDATORS = "packages/schemas/dist/generated";
/** The shard's start: its toolchain and shard, written before any test runs. */
export const CI_TEST_LEDGER_START = "start.json";
/** One JSON result per finished test file, appended as each file ends. */
export const CI_TEST_LEDGER_RESULTS = "results.jsonl";
/** The folder of the finished ledger, below the directory of its shard. */
export const CI_TEST_LEDGER_FOLDER = "ledger";

export const ciTestRepositoryPath = (root, path) => relative(root, path).split("\\").join("/");

const gitOf = (root) => (args) =>
  execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

/**
 * What a shard ran: its run, and the commit, tree, and parents it checked out. A pull request's
 * merge is made in the job, so a later reader makes it again from its parents (ADR-1183, step 3).
 */
export function readCiTestRun(root, { index, count }) {
  const [revision, tree, ...parents] = gitOf(root)(["show", "-s", "--format=%H %T %P", "HEAD"])
    .trim()
    .split(" ");
  return {
    id: process.env.GITHUB_RUN_ID ?? "local",
    attempt: process.env.GITHUB_RUN_ATTEMPT ?? "local",
    revision,
    tree,
    parents,
    observedAt: new Date().toISOString(),
    shard: { index, count },
  };
}

/** The shard's tracked paths and toolchain, computed once when the shard starts. */
export async function readCiTestLedgerStart(root, config) {
  const tracked = new Set(gitOf(root)(["ls-files", "-z"]).split("\0").filter(Boolean));
  const setupFiles = [...(config.setupFiles ?? []), ...(config.globalSetup ?? [])]
    .map((path) => ciTestRepositoryPath(root, path))
    .filter((path) => tracked.has(path));
  return {
    tracked,
    toolchain: {
      ...(await computeCiTestToolchainDigest({ repositoryRoot: root, tracked, setupFiles })),
      observed: observeCiTestToolchain(),
    },
  };
}

async function readSpool(directory) {
  const records = [];
  let names = [];
  try {
    names = await readdir(directory);
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  for (const name of names.filter((entry) => entry.endsWith(".json")).sort()) {
    try {
      records.push(JSON.parse(await readFile(resolve(directory, name), "utf8")));
    } catch {
      // A record cut off mid-write leaves its process unobserved.
    }
  }
  return records;
}

async function readWorkspaces(root, tracked) {
  const workspaces = new Map();
  for (const path of tracked) {
    if (!/^(?:apps|packages)\/[^/]+\/package\.json$/u.test(path)) continue;
    const { name } = JSON.parse(await readFile(resolve(root, path), "utf8"));
    if (typeof name === "string") workspaces.set(name, path.slice(0, -"/package.json".length));
  }
  return workspaces;
}

/** Generated outputs whose generators record their sources; a missing record maps nothing. */
async function readGeneratedOutputs(root) {
  const read = async (path) => {
    try {
      return JSON.parse(await readFile(resolve(root, path), "utf8"));
    } catch {
      return null;
    }
  };
  return new Map([
    ...readBundleMetafile(await read(BUNDLE_METAFILE)),
    ...readSchemaValidatorManifest(
      await read(`${SCHEMA_VALIDATORS}/manifest.json`),
      SCHEMA_VALIDATORS,
      await listFiles(resolve(root, SCHEMA_VALIDATORS)),
    ),
  ]);
}

/**
 * Lists the files the generator left in `directory`, relative and `/`-separated, so the map follows
 * what it wrote instead of a list of names. Dot paths are its staging; a missing directory lists none, and any other read failure is the ledger's.
 */
async function listFiles(directory) {
  let entries;
  try {
    entries = await readdir(directory, { recursive: true, withFileTypes: true });
  } catch (error) {
    if (error?.code === "ENOENT") return [];
    throw error;
  }
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => ciTestRepositoryPath(directory, resolve(entry.parentPath, entry.name)))
    .filter((path) => !path.split("/").some((part) => part.startsWith(".")))
    .sort();
}

/** Drops per-file path lists while keeping results, reasons and counts. */
function reduce(ledger) {
  return {
    ...ledger,
    reduced: true,
    setup: null,
    paths: [],
    buildOutputs: [],
    unmappedBuildOutputs: [],
    files: ledger.files.map((file) => ({
      ...file,
      inputs: [],
      read: [],
      listings: [],
      trees: [],
      absent: [],
      dependencies: [],
      untracked: [],
      uncacheableReasons: [...new Set([...file.uncacheableReasons, "module_graph_unavailable"])],
    })),
  };
}

/**
 * Writes `ledger/ledger-shard-<i>-of-<n>.json` under `directory` and returns its summary line.
 * `partial` marks a ledger salvaged from a shard that ended before its run did; it holds only the
 * files that finished, and no reader reuses a result from it. `changes` compares the shard's trees;
 * a salvaged shard has none. `unnamedFailure` marks one whose shard failed for something that no file's
 * result says, so none of its passes is sure.
 */
export async function writeCiTestLedger({
  root,
  directory,
  results,
  tracked,
  toolchain,
  shard,
  changes = null,
  partial = false,
  unnamedFailure = false,
}) {
  const ledger = createCiTestLedger({
    results,
    records: await readSpool(resolve(directory, "spool")),
    tracked,
    generated: await readGeneratedOutputs(root),
    workspaces: await readWorkspaces(root, tracked),
    toolchain,
    changes,
    run: readCiTestRun(root, shard),
  });
  if (partial) ledger.partial = true;
  if (unnamedFailure) ledger.unnamedFailure = true;
  let text = JSON.stringify(ledger);
  if (Buffer.byteLength(text) > maximumLedgerBytes) text = JSON.stringify(reduce(ledger));
  const output = resolve(directory, CI_TEST_LEDGER_FOLDER);
  await mkdir(output, { recursive: true });
  const name = `ledger-shard-${shard.index}-of-${shard.count}.json`;
  await writeFile(resolve(output, name), `${text}\n`);
  const { summary } = ledger;
  return (
    `CI test ledger${partial ? " (partial)" : ""}: ${summary.files} files, ` +
    `${summary.cacheable} with a complete closure, ${summary.records} process records, ` +
    `${Buffer.byteLength(text)} bytes in ${name}\n`
  );
}

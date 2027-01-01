import { mapCiTestBuildOutputs } from "./ci-test-build-output-map.mjs";
import { MAXIMUM_SAMPLES, collectProcessRecords, isSetup } from "./ci-test-ledger-records.mjs";
import { createCiTestShardWrites } from "./ci-test-ledger-writes.mjs";
import setupIdentity from "./ci-test-setup-identity.cjs";

/**
 * Builds one shard's test input ledger (ADR-0565) from Vitest's per-file results and the process
 * records the recorder spooled. The ledger is observation only: nothing reads it to select,
 * skip or judge tests. Each file lists what its worker and every observed descendant read, with
 * repository paths stored once in a shared path table, and the closed reasons why its recorded
 * closure could not yet key a reuse.
 */
export const CI_TEST_LEDGER_CONTRACT = "lervo-ci-test-ledger-v2";
export const CI_TEST_UNCACHEABLE = Object.freeze({
  unobservedChild: "unobserved_child",
  gitInRepository: "git_in_repository",
  network: "network",
  hostState: "host_state",
  untrackedInput: "untracked_input",
  moduleGraphUnavailable: "module_graph_unavailable",
  unobservedInput: "unobserved_input",
  shardWrittenInput: "shard_written_input",
});
export const CI_TEST_UNCACHEABLE_REASONS = Object.freeze(Object.values(CI_TEST_UNCACHEABLE));

const { CI_TEST_SETUP } = setupIdentity;

/** What `shardWritten` holds when any process may have written any path. */
const UNOBSERVED_WRITE = "<unobserved write>";
const incompleteNotes = new Set(["module_graph_unavailable", "require_esm_unobserved"]);
const unobservedNotes = new Set(["unobserved_path", "unobserved_write"]);

function trackedDirectoriesOf(tracked) {
  const directories = new Set();
  for (const path of tracked) {
    const parts = path.split("/");
    for (let length = 1; length < parts.length; length += 1)
      directories.add(parts.slice(0, length).join("/"));
  }
  return directories;
}

const listingPath = (key) => key.slice(key.indexOf("\0") + 1);

/**
 * The first path of a closure that something else may have written while the shard ran, or `null`.
 * The compared trees show every change, whoever made it. Without them, a writer the shard did not
 * see may have written anything.
 */
function shardWrittenPath(accumulator, { file, listed, shardWrites, changes }) {
  const paths = [
    file,
    ...accumulator.inputs,
    ...accumulator.trees,
    ...listed,
    ...accumulator.absent,
  ].filter((path) => !path.startsWith(".git:"));
  const dependencies = [...accumulator.dependencies];
  const endedAt = accumulator.records === 0 ? Infinity : accumulator.endedAt;
  const changed = changes?.firstOf({ paths, dependencies }) ?? null;
  if (changed !== null) return changed;
  if (!changes && shardWrites.unseenBefore(file, endedAt)) return UNOBSERVED_WRITE;
  return shardWrites.writtenByOthers(file, [...paths, ...dependencies]);
}

function classify(
  accumulator,
  { file, tracked, trackedDirectories, mappings, shardWrites, changes },
) {
  const reasons = new Set();
  const unobservedChildren = [...accumulator.unobserved.values()].reduce((sum, n) => sum + n, 0);
  if (unobservedChildren > 0) reasons.add(CI_TEST_UNCACHEABLE.unobservedChild);
  const gitPaths = [...accumulator.inputs, ...accumulator.absent, ...accumulator.trees].some(
    (path) => path.startsWith(".git:"),
  );
  if (accumulator.counts.gitInRepository > 0 || gitPaths)
    reasons.add(CI_TEST_UNCACHEABLE.gitInRepository);
  if (accumulator.counts.external > 0) reasons.add(CI_TEST_UNCACHEABLE.network);
  if (accumulator.counts.host > 0) reasons.add(CI_TEST_UNCACHEABLE.hostState);
  const known = (path) =>
    path === "." || tracked.has(path) || trackedDirectories.has(path) || mappings.has(path);
  const listed = [...accumulator.listings.keys()].map(listingPath);
  const untracked = [...accumulator.inputs, ...accumulator.trees, ...listed]
    .filter((path) => !path.startsWith(".git:") && !known(path))
    .sort();
  if (untracked.length > 0) reasons.add(CI_TEST_UNCACHEABLE.untrackedInput);
  if (
    !accumulator.completeRoot ||
    accumulator.truncated ||
    [...accumulator.notes].some((note) => incompleteNotes.has(note))
  )
    reasons.add(CI_TEST_UNCACHEABLE.moduleGraphUnavailable);
  if ([...accumulator.notes].some((note) => unobservedNotes.has(note)))
    reasons.add(CI_TEST_UNCACHEABLE.unobservedInput);
  const written = shardWrittenPath(accumulator, { file, listed, shardWrites, changes });
  if (written !== null) reasons.add(CI_TEST_UNCACHEABLE.shardWrittenInput);
  return {
    reasons: CI_TEST_UNCACHEABLE_REASONS.filter((reason) => reasons.has(reason)),
    untracked,
    written,
  };
}

/** What an account of `accumulator` used, with each path as its number in the ledger's table. */
function closureOf(accumulator, id) {
  const ids = (values) => [...values].sort().map(id);
  return {
    inputs: ids(accumulator.inputs),
    // The inputs whose bytes a process read itself. Of the others it ran what Vitest handed it, or
    // only saw that the path is there (ADR-1183).
    read: ids(accumulator.read),
    listings: [...accumulator.listings]
      .sort(([left], [right]) => (left < right ? -1 : 1))
      .map(([key, digests]) => [
        id(listingPath(key)),
        key.slice(0, key.indexOf("\0")),
        ...[...digests].sort(),
      ]),
    trees: ids(accumulator.trees),
    absent: ids(accumulator.absent),
    dependencies: ids(accumulator.dependencies),
  };
}

/**
 * `results`: `[{ file, result, tests, failures, durationMs, collectMs }]` from Vitest. `records`:
 * parsed spool records. `tracked`: Git-tracked paths. `generated`: generated outputs and their sources,
 * from `readBundleMetafile` and `readSchemaValidatorManifest`.
 * `workspaces`: workspace package name to directory. `changes`: what `compareCiTestTrees` found
 * between the shard's start and end, or `null` when the shard has no such comparison.
 */
export function createCiTestLedger({
  results,
  records,
  tracked,
  generated,
  workspaces,
  toolchain,
  run,
  changes = null,
}) {
  const processes = collectProcessRecords(records);
  const collected = results.map((result) => ({
    result,
    accumulator: processes.ofFile(result.file),
  }));
  // The setup wrote before the first test started, so no test read a path while it changed.
  const shardWrites = createCiTestShardWrites(
    records.filter((record) => !isSetup(record)),
    processes.sees,
  );
  const setup = records.some(isSetup) ? processes.ofFile(CI_TEST_SETUP) : null;
  const repositoryPaths = new Set();
  for (const accumulator of [
    ...collected.map((each) => each.accumulator),
    ...(setup === null ? [] : [setup]),
  ])
    for (const path of [
      ...accumulator.inputs,
      ...accumulator.trees,
      ...[...accumulator.listings.keys()].map(listingPath),
    ])
      if (!path.startsWith(".git:")) repositoryPaths.add(path);
  const trackedDirectories = trackedDirectoriesOf(tracked);
  const { mappings, unmapped } = mapCiTestBuildOutputs({
    paths: repositoryPaths,
    tracked,
    trackedDirectories,
    generated,
    workspaces,
  });

  const table = new Map();
  const paths = [];
  const id = (path) => {
    if (!table.has(path)) {
      table.set(path, paths.length);
      paths.push(path);
    }
    return table.get(path);
  };
  const classified = (accumulator, file) =>
    classify(accumulator, { file, tracked, trackedDirectories, mappings, shardWrites, changes });
  const reasonCounts = Object.fromEntries(CI_TEST_UNCACHEABLE_REASONS.map((reason) => [reason, 0]));
  const files = collected.map(({ result, accumulator }) => {
    const { reasons, untracked, written } = classified(accumulator, result.file);
    for (const reason of reasons) reasonCounts[reason] += 1;
    const { counts } = accumulator;
    return {
      file: result.file,
      result: result.result,
      tests: result.tests,
      failures: result.failures ?? [],
      durationMs: result.durationMs,
      collectMs: result.collectMs,
      ...closureOf(accumulator, id),
      untracked: untracked.slice(0, MAXIMUM_SAMPLES).map(id),
      shardWritten: written,
      children: {
        bootstrap: counts.bootstrap,
        spawned: counts.spawned,
        observed: counts.observed,
        failed: counts.failed,
        gitOutsideRepository: counts.gitOutsideRepository,
        gitInRepository: counts.gitInRepository,
        unobserved: Object.fromEntries([...accumulator.unobserved].sort()),
      },
      network: {
        loopback: counts.loopback,
        localSocket: counts.localSocket,
        external: [...accumulator.external].sort(),
      },
      host: { reads: counts.host, samples: [...accumulator.host].sort() },
      clock: {
        now: counts.clockNow,
        construct: counts.clockConstruct,
        unattributed: counts.clockUnattributed,
      },
      processes: { records: accumulator.records, complete: accumulator.completeRecords },
      notes: [...accumulator.notes].sort(),
      uncacheableReasons: reasons,
      toolchainDigest: toolchain.digest,
    };
  });
  const reached = new Set(collected.map(({ result }) => result.file));
  return {
    schemaVersion: 1,
    contract: CI_TEST_LEDGER_CONTRACT,
    run,
    toolchain,
    // What Vitest's global setup used before the first test; `null` when nothing was recorded.
    setup:
      setup === null
        ? null
        : {
            ...closureOf(setup, id),
            unobserved: Object.fromEntries([...setup.unobserved].sort()),
            uncacheableReasons: classified(setup, CI_TEST_SETUP).reasons,
          },
    paths,
    buildOutputs: [...mappings]
      .sort(([left], [right]) => (left < right ? -1 : 1))
      .map(([output, { via, sources }]) => ({ output: id(output), via, sources: sources.map(id) })),
    unmappedBuildOutputs: [...unmapped].sort().map(id),
    files,
    summary: {
      files: files.length,
      cacheable: files.filter((file) => file.uncacheableReasons.length === 0).length,
      reasons: reasonCounts,
      records: records.length,
      shardWrites: shardWrites.size,
      // `null` is a shard whose trees were not compared, so its unseen writers decide.
      changedPaths: changes === null ? null : changes.changed.length,
      changedPathSamples: changes === null ? [] : changes.changed.slice(0, MAXIMUM_SAMPLES),
      // Each unseen writer taints the files that finish after it starts; the first ones matter.
      unseenWriters: shardWrites.unseenWriters.slice(0, MAXIMUM_SAMPLES),
      unboundRecords: records.filter(
        (record) => !isSetup(record) && (record.file === null || !reached.has(record.file)),
      ).length,
    },
  };
}

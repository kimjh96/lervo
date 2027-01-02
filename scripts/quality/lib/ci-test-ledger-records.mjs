// What the processes of one test file left in the recorder's spool, joined into one account of the
// file (ADR-0565). `ci-test-ledger.mjs` judges that account and writes it down.

import setupIdentity from "./ci-test-setup-identity.cjs";

/** How many examples a ledger keeps of what it otherwise only counts. */
export const MAXIMUM_SAMPLES = 32;

const { CI_TEST_SETUP_END, CI_TEST_SETUP_ROLE } = setupIdentity;

/**
 * A process record is complete once it spooled at `exit`. A Vitest worker's record is complete
 * once it spooled after its file's last hook, because the pool kills workers after that. The record
 * of the global setup is complete once the last setup file ended it.
 */
const isComplete = (record) =>
  record.end === "exit" || (record.role === "worker" && record.end === "file") || isSetup(record);

/** The whole record of Vitest's global setup, which ended before the first worker started. */
export const isSetup = (record) =>
  record.role === CI_TEST_SETUP_ROLE && record.end === CI_TEST_SETUP_END;

/** The name of a thread whose record never got its end marker, among what nobody saw. */
const UNFINISHED_THREAD = "thread (incomplete record)";

/**
 * Whether the record is of a thread that was ended from outside, and so lost what it read last. Node
 * ends the thread of its module hooks that way, which reads every module the process loads.
 */
const isUnfinishedThread = (record) => (record.threadId ?? 0) !== 0 && !isComplete(record);

const tailMatches = (parent, child) =>
  child.length > 0 &&
  child.length <= parent.length &&
  child.every((argument, index) => parent[parent.length - child.length + index] === argument);

function indexRecords(records) {
  const byPid = new Map();
  const byParent = new Map();
  for (const record of records) {
    if (!byPid.has(record.pid)) byPid.set(record.pid, []);
    byPid.get(record.pid).push(record);
    if (!byParent.has(record.ppid)) byParent.set(record.ppid, []);
    byParent.get(record.ppid).push(record);
  }
  return { byPid, byParent };
}

/** Finds the records of one spawned child: by PID, or by its argument tail when only sync APIs ran. */
function childRecords(index, parent, child, file) {
  const candidates =
    child.pid === null
      ? (index.byParent.get(parent.pid) ?? []).filter((record) =>
          tailMatches(child.args, record.invocation ?? []),
        )
      : (index.byPid.get(child.pid) ?? []).filter((record) => record.ppid === parent.pid);
  return candidates.filter((record) => record.file === null || record.file === file);
}

/**
 * Whether each run of one spawned child left a whole record. A synchronous call leaves no PID, so its
 * runs are found by their arguments, and one whole record could stand for another run that was killed.
 * Then there have to be as many whole records as calls that could have left them.
 */
function everyRunIsWhole(index, parent, child, file, matched) {
  if (child.pid !== null) return matched.some(isComplete);
  // The threads of a process start children under its PID too, each in a record of its own.
  const started = index.byPid
    .get(parent.pid)
    .filter((record) => record.ppid === parent.ppid && record.file === parent.file)
    .flatMap(({ children }) => children ?? []);
  const named = new Set(started.map(({ pid }) => pid));
  const ownRuns = matched.filter(({ pid, threadId }) => !named.has(pid) && (threadId ?? 0) === 0);
  const calls = started.filter(
    (each) =>
      each.pid === null &&
      !each.failed &&
      each.inherited &&
      childRecords(index, parent, each, file).some((record) => ownRuns.includes(record)),
  );
  const expected = calls.reduce((sum, { count }) => sum + (count ?? 1), 0);
  return expected > 0 && ownRuns.filter(isComplete).length >= expected;
}

function createAccumulator() {
  return {
    inputs: new Set(),
    read: new Set(),
    absent: new Set(),
    trees: new Set(),
    listings: new Map(),
    dependencies: new Set(),
    host: new Set(),
    external: new Set(),
    notes: new Set(),
    unobserved: new Map(),
    counts: {
      bootstrap: 0,
      spawned: 0,
      observed: 0,
      failed: 0,
      gitOutsideRepository: 0,
      gitInRepository: 0,
      host: 0,
      loopback: 0,
      localSocket: 0,
      external: 0,
      clockNow: 0,
      clockConstruct: 0,
      clockUnattributed: 0,
    },
    records: 0,
    completeRecords: 0,
    endedAt: -Infinity,
    completeRoot: false,
    truncated: false,
  };
}

const addUnobserved = ({ unobserved }, name, count) =>
  unobserved.set(name, (unobserved.get(name) ?? 0) + count);

function absorb(accumulator, record) {
  accumulator.records += 1;
  accumulator.endedAt = Math.max(accumulator.endedAt, record.spooledAt ?? Infinity);
  if (isComplete(record)) accumulator.completeRecords += 1;
  if (isUnfinishedThread(record)) addUnobserved(accumulator, UNFINISHED_THREAD, 1);
  if (record.role !== "process" && isComplete(record)) accumulator.completeRoot = true;
  if (record.truncated) accumulator.truncated = true;
  for (const path of record.reads ?? []) accumulator.read.add(path);
  for (const path of [...(record.inputs ?? []), ...(record.modules ?? [])])
    accumulator.inputs.add(path);
  for (const path of record.absent ?? []) accumulator.absent.add(path);
  for (const path of record.trees ?? []) accumulator.trees.add(path);
  for (const [path, kinds] of Object.entries(record.listings ?? {}))
    for (const [kind, digest] of Object.entries(kinds)) {
      const key = `${kind}\0${path}`;
      const known = accumulator.listings.get(key) ?? new Set();
      known.add(digest);
      accumulator.listings.set(key, known);
    }
  for (const key of record.dependencies ?? []) accumulator.dependencies.add(key);
  for (const note of record.notes ?? []) accumulator.notes.add(note);
  for (const [target, values] of [
    [accumulator.host, record.host],
    [accumulator.external, record.external],
  ])
    for (const value of values ?? []) if (target.size < MAXIMUM_SAMPLES) target.add(value);
  for (const key of [
    "host",
    "loopback",
    "localSocket",
    "external",
    "clockNow",
    "clockConstruct",
    "clockUnattributed",
  ])
    accumulator.counts[key] += record.counts?.[key] ?? 0;
  if (record.counts?.childrenDropped) accumulator.truncated = true;
}

/** Walks a file's worker and every child it can match, so each observed descendant contributes. */
function collectFile(file, index, boundRecords) {
  const accumulator = createAccumulator();
  const visited = new Set();
  const queue = [...(boundRecords.get(file) ?? [])];
  while (queue.length > 0) {
    const record = queue.shift();
    if (visited.has(record)) continue;
    visited.add(record);
    absorb(accumulator, record);
    for (const child of record.children ?? []) {
      const count = child.count ?? 1;
      if (child.bootstrap) {
        accumulator.counts.bootstrap += count;
        continue;
      }
      accumulator.counts.spawned += count;
      if (child.failed) {
        accumulator.counts.failed += count;
        continue;
      }
      const matched = child.inherited ? childRecords(index, record, child, file) : [];
      if (everyRunIsWhole(index, record, child, file, matched)) {
        accumulator.counts.observed += 1;
        queue.push(...matched);
      } else if (matched.length > 0) {
        // Its record never got the end marker: the child was killed or is still running.
        addUnobserved(accumulator, `${child.command} (incomplete record)`, count);
        queue.push(...matched);
      } else if (child.command === "git") {
        // A working directory the recorder could not read may be the repository.
        if (child.cwd.startsWith("<") && child.cwd !== "<unknown>")
          accumulator.counts.gitOutsideRepository += count;
        else accumulator.counts.gitInRepository += count;
      } else {
        const name = child.inherited ? child.command : `${child.command} (no recorder)`;
        addUnobserved(accumulator, name, count);
      }
    }
  }
  return accumulator;
}

/**
 * `ofFile(file)`: what its worker and every observed descendant did. `sees(record, child)`: whether
 * a child that `record` started left a whole record of its own, its threads included.
 */
export function collectProcessRecords(records) {
  const index = indexRecords(records);
  const boundRecords = new Map();
  for (const record of records) {
    if (record.file === null) continue;
    if (!boundRecords.has(record.file)) boundRecords.set(record.file, []);
    boundRecords.get(record.file).push(record);
  }
  return {
    ofFile: (file) => collectFile(file, index, boundRecords),
    sees(record, child) {
      if (child.inherited !== true) return false;
      const matched = childRecords(index, record, child, record.file);
      return (
        everyRunIsWhole(index, record, child, record.file, matched) &&
        !matched.some(isUnfinishedThread)
      );
    },
  };
}

// What the processes of one test file left in the recorder's spool, joined into one account of the
// file (ADR-0565). `ci-test-ledger.mjs` judges that account and writes it down.

import recordForm from "./ci-test-input-record-form.cjs";
import setupIdentity from "./ci-test-setup-identity.cjs";

/** How many examples a ledger keeps of what it otherwise only counts. */
export const MAXIMUM_SAMPLES = 32;

const { CI_TEST_JOURNAL_END } = recordForm;
const { CI_TEST_SETUP_END, CI_TEST_SETUP_ROLE } = setupIdentity;

/**
 * A process record is complete once it spooled at `exit`, or when a killed process kept a journal. A Vitest worker's record is complete
 * once it spooled after its file's last hook, because the pool kills workers after that. The record
 * of the global setup is complete once the last setup file ended it.
 */
const isComplete = (record) =>
  record.end === "exit" ||
  record.end === CI_TEST_JOURNAL_END ||
  (record.role === "worker" && record.end === "file") ||
  isSetup(record);

/** The whole record of Vitest's global setup, which ended before the first worker started. */
export const isSetup = (record) =>
  record.role === CI_TEST_SETUP_ROLE && record.end === CI_TEST_SETUP_END;

const isMain = (record) => (record.threadId ?? 0) === 0;

/** The name of a thread whose record never got its end marker, among what nobody saw. */
const UNFINISHED_THREAD = "thread (incomplete record)";

/**
 * Whether the record is of a thread that was ended from outside, and so lost what it read last. Node
 * ends the thread of its module hooks that way, which reads every module the process loads.
 */
const isUnfinishedThread = (record) => !isMain(record) && !isComplete(record);

/** The name of a thread that left no record at all, such as one with an environment of its own. */
const UNRECORDED_THREAD = "thread (no recorder)";

function indexRecords(records) {
  const byPid = new Map();
  for (const record of records) {
    if (!byPid.has(record.pid)) byPid.set(record.pid, []);
    byPid.get(record.pid).push(record);
  }
  return byPid;
}

/** The records of one spawned child, one for each of its threads. */
function childRecords(byPid, parent, child, file) {
  if (child.pid === null || !child.inherited) return [];
  return (byPid.get(child.pid) ?? []).filter(
    (record) => record.ppid === parent.pid && (record.file === null || record.file === file),
  );
}

/** Whether the process itself, and not only a thread of it, ended its record. */
const isWhole = (matched) => matched.some((record) => isMain(record) && isComplete(record));

/** How many threads the process of this record started that left no record. */
function unrecordedThreads(byPid, record) {
  const recorded = new Set(
    (byPid.get(record.pid) ?? [])
      .filter(({ ppid }) => ppid === record.ppid)
      .map(({ threadId }) => threadId),
  );
  return (record.threads ?? []).filter((id) => !recorded.has(id)).length;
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
  if (record.role !== "process" && isMain(record) && isComplete(record))
    accumulator.completeRoot = true;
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
function collectFile(file, byPid, boundRecords) {
  const accumulator = createAccumulator();
  const visited = new Set();
  const queue = [...(boundRecords.get(file) ?? [])];
  while (queue.length > 0) {
    const record = queue.shift();
    if (visited.has(record)) continue;
    visited.add(record);
    absorb(accumulator, record);
    const unrecorded = unrecordedThreads(byPid, record);
    if (unrecorded > 0) addUnobserved(accumulator, UNRECORDED_THREAD, unrecorded);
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
      // Node answered from itself, so there was nothing of the repository to record.
      if (child.idle) {
        accumulator.counts.observed += count;
        continue;
      }
      const matched = childRecords(byPid, record, child, file);
      if (isWhole(matched)) {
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
  const byPid = indexRecords(records);
  const boundRecords = new Map();
  for (const record of records) {
    if (record.file === null) continue;
    if (!boundRecords.has(record.file)) boundRecords.set(record.file, []);
    boundRecords.get(record.file).push(record);
  }
  return {
    ofFile: (file) => collectFile(file, byPid, boundRecords),
    sees(record, child) {
      if (child.idle) return true;
      const matched = childRecords(byPid, record, child, record.file);
      return (
        isWhole(matched) &&
        !matched.some((each) => isUnfinishedThread(each) || unrecordedThreads(byPid, each) > 0)
      );
    },
  };
}

// ADR-0968: where each checkout's record of written breaks is kept. Host-private state beside the
// turn judgments, one small file per checkout, every change made under one short lock, and pruned
// to a bound, so a long-lived host never grows it and a tool call reads only its own checkout.
import { createHash } from "node:crypto";
import { readdir, rm, stat } from "node:fs/promises";
import { resolve } from "node:path";

import { withSqliteFileLock } from "@lervo/sqlite-connection";

import { TURN_JUDGMENT_STATE_ROOT } from "./owner-rule-turn-judgments.js";
import { boundedWrittenRecord, withoutWrittenBreaks } from "./owner-rule-written-bound.js";
import { type WrittenRecord } from "./owner-rule-written-record.js";
import {
  ensurePrivateDirectory,
  readPrivateJsonFile,
  writePrivateJsonFile,
} from "./private-state-file.js";

const DIRECTORY = `${TURN_JUDGMENT_STATE_ROOT}/written-breaks`;
const LOCK = `${TURN_JUDGMENT_STATE_ROOT}/written-breaks.lock`;
const FILE = /^[a-f0-9]{32}\.json$/u;
/** Checkouts whose record is kept; the least recently changed go first. */
const MAXIMUM_CHECKOUTS = 256;
const MAXIMUM_BYTES = 512 * 1024;

const fileName = (checkout: string) =>
  `${createHash("sha256").update(checkout).digest("hex").slice(0, 32)}.json`;

/** The record exists and cannot be read, so nothing reads it as empty or writes over it. */
class WrittenRecordUnreadableError extends Error {
  constructor(readonly path: string) {
    super(`The record ${path} exists but cannot be read; nothing was written over it.`);
    this.name = "WrittenRecordUnreadableError";
  }
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === "string";
const isTextOrNull = (value: unknown) => value === null || isText(value);
const isTextOrAbsent = (value: unknown) => value === undefined || isText(value);
const isCount = (value: unknown) => Number.isSafeInteger(value) && (value as number) >= 0;
const isTexts = (value: unknown) => Array.isArray(value) && value.every(isText);
/** A commit's judgment and an answer's review go through the same states. */
const CHECK_STATES = new Set<unknown>(["waiting", "checking", "done"]);

const isCommit = (value: unknown) =>
  isObject(value) &&
  isText(value.hash) &&
  isTextOrNull(value.previous) &&
  isTextOrNull(value.branch) &&
  CHECK_STATES.has(value.state) &&
  isText(value.seenAt) &&
  (value.state === "checking" ? isText(value.since) : isTextOrAbsent(value.since)) &&
  (value.only === undefined || isTexts(value.only)) &&
  isObject(value.unchecked) &&
  isCount(value.unchecked.files) &&
  isTexts(value.unchecked.named) &&
  typeof value.unread === "boolean" &&
  [value.attempts, value.cleared, value.undecided].every(isCount);

const ANSWER_KINDS = new Set<unknown>(["not_a_break", "corrected", "changed", "later"]);
const REVIEW_VERDICTS = new Set<unknown>(["break", "no_break", "cannot_tell", "unread"]);
const TELL_AGAIN = new Set<unknown>(["upheld", "record_closed"]);

const isAnswer = (value: unknown) =>
  isObject(value) &&
  ANSWER_KINDS.has(value.kind) &&
  isText(value.at) &&
  [value.words, value.lookedAt, value.correctedIn].every(isTextOrAbsent) &&
  (value.kind === "later" ? isText(value.item) : value.item === undefined) &&
  [value.see, value.rules].every((named) => named === undefined || isTexts(named));

const isReview = (value: unknown) =>
  isObject(value) &&
  CHECK_STATES.has(value.state) &&
  isCount(value.attempts) &&
  (value.state === "checking" ? isText(value.since) : isTextOrAbsent(value.since)) &&
  (value.state === "done" ? REVIEW_VERDICTS.has(value.verdict) : value.verdict === undefined) &&
  isTextOrAbsent(value.reason);

const isUpheld = (value: unknown) =>
  isObject(value) &&
  ANSWER_KINDS.has(value.kind) &&
  [value.reason, value.at].every(isText) &&
  isTextOrAbsent(value.words);

const isBreak = (value: unknown) =>
  isObject(value) &&
  [
    value.id,
    value.ruleId,
    value.rule,
    value.ruleWords,
    value.path,
    value.quote,
    value.reason,
    value.commit,
    value.foundAt,
  ].every(isText) &&
  isTextOrNull(value.branch) &&
  [
    value.deliveredAt,
    value.endedAt,
    value.askedAt,
    value.turnEndedAt,
    value.unseenAt,
    value.goneAt,
    value.toldAgainAt,
    value.disputeRefusedAt,
  ].every(isTextOrAbsent) &&
  (value.lines === undefined || isTexts(value.lines)) &&
  (value.tellAgain === undefined || TELL_AGAIN.has(value.tellAgain)) &&
  (value.answer === undefined || isAnswer(value.answer)) &&
  (value.review === undefined || (value.answer !== undefined && isReview(value.review))) &&
  (value.upheld === undefined || isUpheld(value.upheld));

const isDropped = (value: unknown) =>
  isObject(value) &&
  [value.commits, value.breaks, value.untold].every(isCount) &&
  (value.open === undefined || isCount(value.open)) &&
  isText(value.newestAt);

const isOutside = (value: unknown) =>
  isObject(value) && isText(value.head) && isTexts(value.commits);

const isRecord = (value: unknown): value is WrittenRecord =>
  isObject(value) &&
  value.schemaVersion === 1 &&
  [value.checkout, value.head, value.lookedAt, value.updatedAt].every(isText) &&
  isTextOrAbsent(value.unlistedSince) &&
  isTextOrAbsent(value.postponedUnreadSince) &&
  Array.isArray(value.commits) &&
  value.commits.every(isCommit) &&
  Array.isArray(value.breaks) &&
  value.breaks.every(isBreak) &&
  (value.outside === undefined || isOutside(value.outside)) &&
  (value.dropped === undefined || isDropped(value.dropped));

/** A missing file is null; one that cannot be read throws. */
async function readRecordFile(path: string): Promise<WrittenRecord | null> {
  const read = await readPrivateJsonFile(path, MAXIMUM_BYTES);
  if (read.status === "absent") return null;
  if (read.status === "invalid" || !isRecord(read.value))
    throw new WrittenRecordUnreadableError(path);
  return read.value;
}

/** One checkout's record as it reads now, without the lock; null for one never looked at. */
export function readWrittenRecord(root: string, checkout: string): Promise<WrittenRecord | null> {
  return readRecordFile(resolve(root, DIRECTORY, fileName(checkout)));
}

/** The record at most as large as a reader reads; the breaks that do not fit are counted. */
function written(record: WrittenRecord): WrittenRecord {
  let kept = boundedWrittenRecord(record);
  while (
    kept.breaks.length > 0 &&
    Buffer.byteLength(JSON.stringify(kept, null, 2)) >= MAXIMUM_BYTES
  )
    kept = withoutWrittenBreaks(kept, 1);
  return kept;
}

/** `names` with when each was last changed, newest first; one removed meanwhile is left out. */
async function newestFirst(directory: string, names: readonly string[]): Promise<string[]> {
  const dated = await Promise.all(
    names.map(async (name) => {
      try {
        return [{ name, changedAt: (await stat(resolve(directory, name))).mtimeMs }];
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
        throw error;
      }
    }),
  );
  return dated
    .flat()
    .sort((left, right) => right.changedAt - left.changedAt)
    .map(({ name }) => name);
}

/** Removes the least recently changed records past the bound, never `keep`. */
async function prune(directory: string, keep: string): Promise<void> {
  const names = (await readdir(directory)).filter((name) => FILE.test(name) && name !== keep);
  if (names.length < MAXIMUM_CHECKOUTS) return;
  const dated = await Promise.all(
    names.map(async (name) => ({
      name,
      changedAt: (await stat(resolve(directory, name)).catch(() => null))?.mtimeMs ?? 0,
    })),
  );
  dated.sort((left, right) => left.changedAt - right.changedAt);
  for (const { name } of dated.slice(0, dated.length - (MAXIMUM_CHECKOUTS - 1)))
    await rm(resolve(directory, name), { force: true });
}

/**
 * Changes one checkout's record under the lock: `change` gets the record as it reads now, or null
 * for a checkout never looked at, and returns the record to write, or null to write nothing, with
 * its own result. The lock wait is at most `waitMs`; past it this throws and nothing was written.
 * A record that cannot be read throws too and is never written over.
 */
export async function updateWrittenRecord<T>(
  root: string,
  checkout: string,
  change: (current: WrittenRecord | null) => { record: WrittenRecord | null; result: T },
  options: { waitMs: number },
): Promise<T> {
  const directory = resolve(root, DIRECTORY);
  await ensurePrivateDirectory(directory);
  const name = fileName(checkout);
  return withSqliteFileLock(
    resolve(root, LOCK),
    async () => {
      const current = await readRecordFile(resolve(directory, name));
      const { record, result } = change(current);
      if (record !== null) {
        await writePrivateJsonFile(resolve(directory, name), written(record));
        if (current === null) await prune(directory, name);
      }
      return result;
    },
    { waitMs: Math.max(0, options.waitMs) },
  );
}

/** Records read for a report. */
export interface WrittenRecordRead {
  records: WrittenRecord[];
  unreadable: number;
}

async function recordNames(directory: string): Promise<string[]> {
  const names = await readdir(directory).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  return names.filter((name) => FILE.test(name));
}

/** One record; null for a file removed meanwhile, undefined for one that cannot be read. */
const recordOrUnreadable = (directory: string, name: string) =>
  readRecordFile(resolve(directory, name)).catch((error: unknown) => {
    if (error instanceof WrittenRecordUnreadableError) return undefined;
    throw error;
  });

/**
 * The most recently changed record that `holds` what is looked for, or how many could not be read.
 * It reads no further than that one: telling a break changes its record, so an answer finds it among
 * the first, and only a search that ends with nothing reads them all.
 */
export async function findWrittenRecord(
  root: string,
  holds: (record: WrittenRecord) => boolean,
): Promise<{ record: WrittenRecord } | { record: null; unreadable: number }> {
  const directory = resolve(root, DIRECTORY);
  let unreadable = 0;
  for (const name of await newestFirst(directory, await recordNames(directory))) {
    const record = await recordOrUnreadable(directory, name);
    if (record === undefined) unreadable += 1;
    else if (record !== null && holds(record)) return { record };
  }
  return { record: null, unreadable };
}

/**
 * Every checkout's record last changed at or after `since`, and how many files could not be read,
 * which a report says instead of counting them as checked.
 */
export async function readWrittenRecords(root: string, since: Date): Promise<WrittenRecordRead> {
  const directory = resolve(root, DIRECTORY);
  const records: WrittenRecord[] = [];
  let unreadable = 0;
  for (const name of await recordNames(directory)) {
    const record = await recordOrUnreadable(directory, name);
    if (record === undefined) unreadable += 1;
    else if (record !== null && Date.parse(record.updatedAt) >= since.getTime())
      records.push(record);
  }
  return { records, unreadable };
}

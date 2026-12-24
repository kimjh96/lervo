// ADR-0928: where a lesson comparison trial and each provider session's part in it are kept.
// Host-private state beside the turn judgments: one file that names the trial, absent when none
// runs, and one small file per session, changed under one short lock and pruned to a bound.
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, rm } from "node:fs/promises";
import { resolve } from "node:path";

import { replaceFile } from "@lervo/filesystem-durability";
import { withSqliteFileLock } from "@lervo/sqlite-connection";

import type { LessonComparisonRecord, LessonComparisonTrial } from "./lesson-comparison.js";
import { TURN_JUDGMENT_STATE_ROOT } from "./owner-rule-turn-judgments.js";

const DIRECTORY = `${TURN_JUDGMENT_STATE_ROOT}/lesson-comparison`;
const LOCK = `${TURN_JUDGMENT_STATE_ROOT}/lesson-comparison.lock`;
const TRIAL = "trial.json";
const SESSION_FILE = /^[a-f0-9]{32}\.json$/u;
/** Sessions whose record is kept; the least recently changed go first. */
const MAXIMUM_SESSIONS = 256;
/** Past what a record at its own bounds takes, so only a foreign file is over it. */
const MAXIMUM_BYTES = 2 * 1024 * 1024;

export interface LessonComparisonSession {
  provider: "claude" | "codex";
  providerSessionId: string;
}

const sessionFile = ({ provider, providerSessionId }: LessonComparisonSession) =>
  `${createHash("sha256").update(`${provider}\0${providerSessionId}`).digest("hex").slice(0, 32)}.json`;

/** The file exists and does not read, so nothing takes it as absent or writes over it. */
export class LessonComparisonUnreadableError extends Error {
  constructor(
    readonly path: string,
    options?: { cause: unknown },
  ) {
    super(`The lesson comparison file ${path} exists but cannot be read.`, options);
    this.name = "LessonComparisonUnreadableError";
  }
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isTime = (value: unknown) => typeof value === "string" && !Number.isNaN(Date.parse(value));

const isTrial = (value: unknown): value is LessonComparisonTrial =>
  isObject(value) &&
  typeof value.id === "string" &&
  isTime(value.startedAt) &&
  isTime(value.endsAt);

const isRecord = (value: unknown): value is LessonComparisonRecord =>
  isObject(value) &&
  (value.provider === "claude" || value.provider === "codex") &&
  typeof value.agentId === "string" &&
  typeof value.transcriptPath === "string" &&
  isTime(value.updatedAt) &&
  Number.isSafeInteger(value.turnsDropped) &&
  Number.isSafeInteger(value.unplacedCalls) &&
  Array.isArray(value.turns) &&
  value.turns.every(
    (turn: unknown) =>
      isObject(turn) &&
      typeof turn.key === "string" &&
      typeof turn.trialId === "string" &&
      (turn.arm === "compare" || turn.arm === "control") &&
      isTime(turn.openedAt) &&
      Number.isSafeInteger(turn.holds) &&
      Array.isArray(turn.calls),
  );

async function readFileAs<T>(
  path: string,
  accepts: (value: unknown) => value is T,
): Promise<T | null> {
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new LessonComparisonUnreadableError(path, { cause: error });
  }
  try {
    const stats = await handle.stat();
    if (!stats.isFile() || stats.size > MAXIMUM_BYTES)
      throw new LessonComparisonUnreadableError(path);
    const value: unknown = JSON.parse(await handle.readFile("utf8"));
    if (!accepts(value)) throw new LessonComparisonUnreadableError(path);
    return value;
  } catch (error) {
    if (error instanceof LessonComparisonUnreadableError) throw error;
    throw new LessonComparisonUnreadableError(path, { cause: error });
  } finally {
    await handle.close();
  }
}

/** Creates the state directory level by level, owner-only, and refuses one that is a link. */
async function stateDirectory(root: string): Promise<string> {
  let directory = resolve(root);
  for (const part of DIRECTORY.split("/")) {
    directory = resolve(directory, part);
    await mkdir(directory, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") throw error;
    });
    const observed = await lstat(directory);
    if (!observed.isDirectory() || observed.isSymbolicLink())
      throw new Error("The lesson comparison state directory is invalid.");
  }
  return directory;
}

const write = (path: string, value: unknown) =>
  replaceFile(path, `${JSON.stringify(value)}\n`, { mode: 0o600, syncDirectory: false });

/** The trial last started here, ended or not; null when there is none. */
export function readLessonComparisonTrial(root: string): Promise<LessonComparisonTrial | null> {
  return readFileAs(resolve(root, DIRECTORY, TRIAL), isTrial);
}

/** Starts `trial`, or ends one early by writing it with an earlier end. */
export async function writeLessonComparisonTrial(
  root: string,
  trial: LessonComparisonTrial,
): Promise<void> {
  await write(resolve(await stateDirectory(root), TRIAL), trial);
}

/** Removes the least recently changed records past the bound, never `keep`. */
async function prune(directory: string, keep: string): Promise<void> {
  const names = (await readdir(directory)).filter(
    (name) => SESSION_FILE.test(name) && name !== keep,
  );
  if (names.length < MAXIMUM_SESSIONS) return;
  const dated = await Promise.all(
    names.map(async (name) => ({
      name,
      modifiedAt: (await lstat(resolve(directory, name)).catch(() => null))?.mtimeMs ?? 0,
    })),
  );
  dated.sort((left, right) => left.modifiedAt - right.modifiedAt);
  for (const entry of dated.slice(0, dated.length - (MAXIMUM_SESSIONS - 1)))
    await rm(resolve(directory, entry.name), { force: true });
}

/**
 * Changes one session's record under the lock. `change` gets the record as it reads now, or null,
 * and returns the one to write, or null to write nothing. Past `waitMs` this throws and nothing
 * was written; a record that does not read throws and is never written over.
 */
export async function updateLessonComparison<T>(
  root: string,
  session: LessonComparisonSession,
  change: (current: LessonComparisonRecord | null) => {
    record: LessonComparisonRecord | null;
    result: T;
  },
  options: { waitMs: number },
): Promise<T> {
  const directory = await stateDirectory(root);
  const name = sessionFile(session);
  return withSqliteFileLock(
    resolve(root, LOCK),
    async () => {
      const current = await readFileAs(resolve(directory, name), isRecord);
      const { record, result } = change(current);
      if (record !== null) {
        await write(resolve(directory, name), record);
        if (current === null) await prune(directory, name);
      }
      return result;
    },
    { waitMs: options.waitMs },
  );
}

/** Every session's record, and how many files did not read, which a report says. */
export async function readLessonComparisons(
  root: string,
): Promise<{ records: LessonComparisonRecord[]; unreadable: number }> {
  const directory = resolve(root, DIRECTORY);
  const names = await readdir(directory).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  const records: LessonComparisonRecord[] = [];
  let unreadable = 0;
  for (const name of names.filter((item) => SESSION_FILE.test(item))) {
    const record = await readFileAs(resolve(directory, name), isRecord).catch(() => undefined);
    if (record === undefined) unreadable += 1;
    else if (record !== null) records.push(record);
  }
  return { records, unreadable };
}

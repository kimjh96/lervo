// ADR-0928: where a lesson comparison trial and each of its turns are kept. Host-private state
// beside the turn judgments: one file that names the trial, absent when none was started, and one
// directory for each trial with one small file for each turn. A call reads and writes its own
// turn's file alone, under one short lock, and no turn is dropped to make room for another.
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, rm } from "node:fs/promises";
import { resolve } from "node:path";

import { withSqliteFileLock } from "@lervo/sqlite-connection";

import {
  LESSON_HOLD_STATES,
  type LessonComparisonTrial,
  type LessonComparisonTurn,
} from "./lesson-comparison.js";
import { TURN_JUDGMENT_STATE_ROOT } from "./owner-rule-turn-judgments.js";
import { replacePrivateFile } from "./private-file-replace.js";

const DIRECTORY = `${TURN_JUDGMENT_STATE_ROOT}/lesson-comparison`;
const LOCK = `${TURN_JUDGMENT_STATE_ROOT}/lesson-comparison.lock`;
const TRIAL = "trial.json";
const TURN_FILE = /^[a-f0-9]{32}\.json$/u;
/** The calls of a trial that are in no turn's file. */
const OUTSIDE = "outside.json";
/** A trial names a directory, so its ID is one path segment. */
const TRIAL_ID = /^[A-Za-z0-9][\w-]{0,63}$/u;
/**
 * Turns one trial keeps, several times what 14 days of two busy repositories have. Past it a new
 * turn joins neither arm, so no arm loses turns the other keeps.
 */
const MAXIMUM_TURNS = 16_384;
/** How long an ended trial's turns stay for its readers once nothing changes them. */
const TRIAL_RETENTION_MS = 90 * 86_400_000;
/** Past what a turn at its own bounds takes, so only a foreign file is over it. */
const MAXIMUM_BYTES = 256 * 1024;

/** Covered calls of a trial that ran uncompared and are in no arm, by why. */
export interface LessonComparisonOutside {
  /** Lervo could not name the call's turn. */
  unnamedTurn: number;
  /** The call's turn came after the trial had all the turns it keeps. */
  trialFull: number;
}

const turnFile = (turnKey: string) =>
  `${createHash("sha256").update(turnKey).digest("hex").slice(0, 32)}.json`;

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
  TRIAL_ID.test(value.id) &&
  isTime(value.startedAt) &&
  isTime(value.endsAt);

const isCount = (value: unknown) => Number.isSafeInteger(value) && (value as number) >= 0;

const isTurn = (value: unknown): value is LessonComparisonTurn =>
  isObject(value) &&
  typeof value.key === "string" &&
  typeof value.trialId === "string" &&
  (value.arm === "compare" || value.arm === "control") &&
  isTime(value.openedAt) &&
  (value.provider === "claude" || value.provider === "codex") &&
  typeof value.session === "string" &&
  typeof value.agentId === "string" &&
  typeof value.transcriptPath === "string" &&
  isCount(value.lessons) &&
  isObject(value.firstCall) &&
  isCount(value.calls) &&
  isCount(value.pastLimit) &&
  Array.isArray(value.holds) &&
  value.holds.every(
    (hold: unknown) =>
      isObject(hold) &&
      isObject(hold.draft) &&
      Array.isArray(hold.kinds) &&
      Array.isArray(hold.refused) &&
      LESSON_HOLD_STATES.some((state) => state === hold.state),
  );

const isOutside = (value: unknown): value is LessonComparisonOutside =>
  isObject(value) && isCount(value.unnamedTurn) && isCount(value.trialFull);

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
async function stateDirectory(root: string, trialId?: string): Promise<string> {
  let directory = resolve(root);
  for (const part of [...DIRECTORY.split("/"), ...(trialId === undefined ? [] : [trialId])]) {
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

const trialDirectory = (trialId: string) => `${DIRECTORY}/${trialId}`;

const write = (root: string, directory: string, name: string, value: unknown) =>
  replacePrivateFile(root, directory, name, `${JSON.stringify(value)}\n`);

/** The trial last started here, ended or not; null when there is none. */
export function readLessonComparisonTrial(root: string): Promise<LessonComparisonTrial | null> {
  return readFileAs(resolve(root, DIRECTORY, TRIAL), isTrial);
}

/** Ends `trial` early, by writing it with an earlier end. */
export async function writeLessonComparisonTrial(
  root: string,
  trial: LessonComparisonTrial,
): Promise<void> {
  await write(root, DIRECTORY, TRIAL, trial);
}

/** Starts `trial`, and removes the turns of trials whose readers have had their time. */
export async function startLessonComparisonTrial(
  root: string,
  trial: LessonComparisonTrial,
): Promise<void> {
  await writeLessonComparisonTrial(root, trial);
  const directory = await stateDirectory(root);
  const oldest = Date.parse(trial.startedAt) - TRIAL_RETENTION_MS;
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === trial.id) continue;
    const path = resolve(directory, entry.name);
    if ((await lstat(path)).mtimeMs < oldest) await rm(path, { recursive: true, force: true });
  }
}

const NOTHING_OUTSIDE: LessonComparisonOutside = { unnamedTurn: 0, trialFull: 0 };

/** Counts one call that is in no turn; the lock is held. */
async function countOutside(
  root: string,
  trialId: string,
  why: keyof LessonComparisonOutside,
): Promise<void> {
  const directory = trialDirectory(trialId);
  const counted =
    (await readFileAs(resolve(root, directory, OUTSIDE), isOutside)) ?? NOTHING_OUTSIDE;
  await write(root, directory, OUTSIDE, { ...counted, [why]: counted[why] + 1 });
}

const locked = <T>(root: string, waitMs: number, work: () => Promise<T>) =>
  withSqliteFileLock(resolve(root, LOCK), work, { waitMs });

/** Counts a call of the trial whose turn has no name. */
export async function countUnnamedTurnCall(
  root: string,
  trialId: string,
  { waitMs }: { waitMs: number },
): Promise<void> {
  await stateDirectory(root, trialId);
  await locked(root, waitMs, () => countOutside(root, trialId, "unnamedTurn"));
}

/**
 * Changes one turn's file under the lock. `change` gets the turn as it reads now, or null, and
 * returns the one to write, or null to write nothing. Past `waitMs` this throws and nothing was
 * written; a file that does not read throws and is never written over. Returns null, with the call
 * counted outside the arms, when the turn is new and the trial keeps no more.
 */
export async function updateLessonComparisonTurn<T>(
  root: string,
  { trialId, key }: Pick<LessonComparisonTurn, "trialId" | "key">,
  change: (current: LessonComparisonTurn | null) => {
    turn: LessonComparisonTurn | null;
    result: T;
  },
  { waitMs }: { waitMs: number },
): Promise<T | null> {
  const directory = await stateDirectory(root, trialId);
  const name = turnFile(key);
  return locked(root, waitMs, async () => {
    const current = await readFileAs(resolve(directory, name), isTurn);
    const { turn, result } = change(current);
    if (turn === null) return result;
    if (
      current === null &&
      (await readdir(directory)).filter((name) => TURN_FILE.test(name)).length >= MAXIMUM_TURNS
    ) {
      await countOutside(root, trialId, "trialFull");
      return null;
    }
    await write(root, trialDirectory(trialId), name, turn);
    return result;
  });
}

export interface LessonComparisonRead {
  turns: LessonComparisonTurn[];
  outside: LessonComparisonOutside;
  /** Files of the trial that do not read, so what they hold is in no count. */
  unreadable: number;
}

/** Every turn of a trial, the earliest first. */
export async function readLessonComparisonTurns(
  root: string,
  trialId: string,
): Promise<LessonComparisonRead> {
  const directory = resolve(root, DIRECTORY, trialId);
  const names = await readdir(directory).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  const turns: LessonComparisonTurn[] = [];
  let unreadable = 0;
  for (const name of names.filter((item) => TURN_FILE.test(item))) {
    const turn = await readFileAs(resolve(directory, name), isTurn).catch(() => undefined);
    if (turn === undefined) unreadable += 1;
    else if (turn !== null) turns.push(turn);
  }
  const outside = await readFileAs(resolve(directory, OUTSIDE), isOutside).catch(() => undefined);
  if (outside === undefined) unreadable += 1;
  turns.sort((left, right) => left.openedAt.localeCompare(right.openedAt));
  return { turns, outside: outside ?? NOTHING_OUTSIDE, unreadable };
}

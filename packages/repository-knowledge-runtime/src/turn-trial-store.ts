// Where a trial over agents' turns and each of its turns are kept (ADR-0974). Host-private
// state beside the turn judgments: one file that names the trial, absent when none was started, and
// one directory for each trial with one small file for each turn. A call reads and writes its own
// turn's file alone, under one short lock, and no turn is dropped to make room for another. Each
// kind of trial has its own directory and lock, so two that run together never wait on each other.
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, rm } from "node:fs/promises";
import { resolve } from "node:path";

import { inOneOrder } from "@lervo/name-order-contract";
import { withSqliteFileLock } from "@lervo/sqlite-connection";

import { TURN_JUDGMENT_STATE_ROOT } from "./owner-rule-turn-judgments.js";
import { replacePrivateFile } from "./private-file-replace.js";
import type { TurnTrial, TurnTrialTurn } from "./turn-trial.js";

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

/** Covered calls of a trial that are in no arm, by why. */
export interface TurnTrialOutside {
  /** Lervo could not name the call's turn. */
  unnamedTurn: number;
  /** The call's turn came after the trial had all the turns it keeps. */
  trialFull: number;
}

export interface TurnTrialRead<Turn> {
  turns: Turn[];
  outside: TurnTrialOutside;
  /** Files of the trial that do not read, so what they hold is in no count. */
  unreadable: number;
}

/** The file exists and does not read, so nothing takes it as absent or writes over it. */
export class TurnTrialUnreadableError extends Error {
  constructor(
    readonly path: string,
    options?: { cause: unknown },
  ) {
    super(`The trial file ${path} exists but cannot be read.`, options);
    this.name = "TurnTrialUnreadableError";
  }
}

const turnFile = (turnKey: string) =>
  `${createHash("sha256").update(turnKey).digest("hex").slice(0, 32)}.json`;

export const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
export const isCount = (value: unknown) => Number.isSafeInteger(value) && (value as number) >= 0;
const isTime = (value: unknown) => typeof value === "string" && !Number.isNaN(Date.parse(value));

const isTrial = (value: unknown): value is TurnTrial =>
  isObject(value) &&
  typeof value.id === "string" &&
  TRIAL_ID.test(value.id) &&
  isTime(value.startedAt) &&
  isTime(value.endsAt);

const isNamedTurn = (value: unknown): value is Record<string, unknown> =>
  isObject(value) &&
  typeof value.key === "string" &&
  typeof value.trialId === "string" &&
  isTime(value.openedAt) &&
  (value.provider === "claude" || value.provider === "codex") &&
  typeof value.session === "string" &&
  typeof value.agentId === "string" &&
  typeof value.transcriptPath === "string";

const isOutside = (value: unknown): value is TurnTrialOutside =>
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
    throw new TurnTrialUnreadableError(path, { cause: error });
  }
  try {
    const stats = await handle.stat();
    if (!stats.isFile() || stats.size > MAXIMUM_BYTES) throw new TurnTrialUnreadableError(path);
    const value: unknown = JSON.parse(await handle.readFile("utf8"));
    if (!accepts(value)) throw new TurnTrialUnreadableError(path);
    return value;
  } catch (error) {
    if (error instanceof TurnTrialUnreadableError) throw error;
    throw new TurnTrialUnreadableError(path, { cause: error });
  } finally {
    await handle.close();
  }
}

const write = (root: string, directory: string, name: string, value: unknown) =>
  replacePrivateFile(root, directory, name, `${JSON.stringify(value)}\n`);

const NOTHING_OUTSIDE: TurnTrialOutside = { unnamedTurn: 0, trialFull: 0 };

/** Counts one call that is in no turn; the lock is held. */
async function countOutside(
  root: string,
  directory: string,
  why: keyof TurnTrialOutside,
): Promise<void> {
  const counted =
    (await readFileAs(resolve(root, directory, OUTSIDE), isOutside)) ?? NOTHING_OUTSIDE;
  await write(root, directory, OUTSIDE, { ...counted, [why]: counted[why] + 1 });
}

/** One kind of trial's state under a repository's root. */
export interface TurnTrialStore<Turn extends TurnTrialTurn> {
  /** The trial last started here, ended or not; null when there is none. */
  readTrial(root: string): Promise<TurnTrial | null>;
  /** Writes the trial as it is now, such as with an earlier end. */
  writeTrial(root: string, trial: TurnTrial): Promise<void>;
  /** Starts `trial`, and removes the turns of trials whose readers have had their time. */
  startTrial(root: string, trial: TurnTrial): Promise<void>;
  /** Counts a call of the trial whose turn has no name. */
  countUnnamedTurn(root: string, trialId: string, bound: { waitMs: number }): Promise<void>;
  /**
   * Changes one turn's file under the lock. `change` gets the turn as it reads now, or null, and
   * returns the one to write, or null to write nothing. Past `waitMs` this throws and nothing was
   * written; a file that does not read throws and is never written over. Returns null, with the
   * call counted outside the arms, when the turn is new and the trial keeps no more.
   */
  updateTurn<T>(
    root: string,
    turn: Pick<TurnTrialTurn, "trialId" | "key">,
    change: (current: Turn | null) => { turn: Turn | null; result: T },
    bound: { waitMs: number },
  ): Promise<T | null>;
  /** Every turn of a trial, the earliest first. */
  readTurns(root: string, trialId: string): Promise<TurnTrialRead<Turn>>;
}

/**
 * The state of the trials kept under `name`. `records` accepts what the trial itself keeps in a
 * turn; what names the turn is checked here.
 */
export function turnTrialStore<Turn extends TurnTrialTurn>(
  name: string,
  records: (value: Record<string, unknown>) => boolean,
): TurnTrialStore<Turn> {
  const base = `${TURN_JUDGMENT_STATE_ROOT}/${name}`;
  const isTurn = (value: unknown): value is Turn => isNamedTurn(value) && records(value);
  const locked = <T>(root: string, waitMs: number, work: () => Promise<T>) =>
    withSqliteFileLock(resolve(root, `${base}.lock`), work, { waitMs });

  /** Creates the state directory level by level, owner-only, and refuses one that is a link. */
  async function stateDirectory(root: string, trialId?: string): Promise<string> {
    let directory = resolve(root);
    for (const part of [...base.split("/"), ...(trialId === undefined ? [] : [trialId])]) {
      directory = resolve(directory, part);
      await mkdir(directory, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "EEXIST") throw error;
      });
      const observed = await lstat(directory);
      if (!observed.isDirectory() || observed.isSymbolicLink())
        throw new Error(`The ${name} state directory is invalid.`);
    }
    return directory;
  }

  const writeTrial = async (root: string, trial: TurnTrial): Promise<void> => {
    await write(root, base, TRIAL, trial);
  };

  return {
    readTrial: (root) => readFileAs(resolve(root, base, TRIAL), isTrial),
    writeTrial,
    async startTrial(root, trial) {
      await writeTrial(root, trial);
      const directory = await stateDirectory(root);
      const oldest = Date.parse(trial.startedAt) - TRIAL_RETENTION_MS;
      for (const entry of await readdir(directory, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.name === trial.id) continue;
        const path = resolve(directory, entry.name);
        if ((await lstat(path)).mtimeMs < oldest) await rm(path, { recursive: true, force: true });
      }
    },
    async countUnnamedTurn(root, trialId, { waitMs }) {
      await stateDirectory(root, trialId);
      await locked(root, waitMs, () => countOutside(root, `${base}/${trialId}`, "unnamedTurn"));
    },
    async updateTurn(root, { trialId, key }, change, { waitMs }) {
      const directory = await stateDirectory(root, trialId);
      const file = turnFile(key);
      return locked(root, waitMs, async () => {
        const current = await readFileAs(resolve(directory, file), isTurn);
        const { turn, result } = change(current);
        if (turn === null) return result;
        if (
          current === null &&
          (await readdir(directory)).filter((item) => TURN_FILE.test(item)).length >= MAXIMUM_TURNS
        ) {
          await countOutside(root, `${base}/${trialId}`, "trialFull");
          return null;
        }
        await write(root, `${base}/${trialId}`, file, turn);
        return result;
      });
    },
    async readTurns(root, trialId) {
      const directory = resolve(root, base, trialId);
      const names = await readdir(directory).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return [];
        throw error;
      });
      const turns: Turn[] = [];
      let unreadable = 0;
      for (const file of names.filter((item) => TURN_FILE.test(item))) {
        const turn = await readFileAs(resolve(directory, file), isTurn).catch(() => undefined);
        if (turn === undefined) unreadable += 1;
        else if (turn !== null) turns.push(turn);
      }
      const outside = await readFileAs(resolve(directory, OUTSIDE), isOutside).catch(
        () => undefined,
      );
      if (outside === undefined) unreadable += 1;
      turns.sort((left, right) => inOneOrder(left.openedAt, right.openedAt));
      return { turns, outside: outside ?? NOTHING_OUTSIDE, unreadable };
    },
  };
}

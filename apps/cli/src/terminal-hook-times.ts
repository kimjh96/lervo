// The outside timer of whole terminal hooks (resident-context-socket.md#hook-times): each UTC day,
// how many hooks of each kind the context server answered within each fixed time bucket, and how
// many requests it took or declined but could not time. No event records a hook's
// time: an event per tool hook would add about 65,000 events a day to an append-only store that
// gets about 7,500, so the counts live in small files beside the socket instead.
//
// Each server process writes only its own file, so a server that overlaps its replacement never
// writes the other's counts; a day's report sums every file. Files untouched for the kept days
// are removed when a server starts.
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import type { TerminalHookConditions } from "./terminal-hook-conditions.js";
import {
  addHookStageCounts,
  countHookStages,
  isHookStageCounts,
  type HookStageCounts,
  type HookStageTally,
  type TerminalHookStages,
} from "./terminal-hook-stage-times.js";

/** The directory, beside the socket, that holds one file per server process. */
export const TERMINAL_HOOK_TIMES_DIRECTORY = "hook-times";
/** How many UTC days a file keeps, and how long an untouched file stays. */
const TERMINAL_HOOK_TIMES_DAYS = 14;
const DAY_MILLISECONDS = 86_400_000;
/**
 * How long the first unwritten count waits for others before one write carries them all. It bounds
 * a server's writes by the time it runs, not by its hooks, and what a forced kill loses.
 */
const TERMINAL_HOOK_TIMES_WRITE_WAIT_MS = 10_000;
const FILE = /^server-\d{1,10}-\d{1,16}\.json$/u;
const TEMPORARY = /^server-\d{1,10}-\d{1,16}\.json(?:\.exit)?\.tmp$/u;
const SCHEMA_VERSION = 1;

/** Ascending upper bounds, in milliseconds, of the buckets a time falls in: at most each bound. */
function bucketBounds(): readonly number[] {
  const bounds: number[] = [];
  const step = (from: number, to: number, by: number) => {
    for (let bound = from; bound <= to; bound += by) bounds.push(bound);
  };
  // Fine where the 200 ms tool hook target is judged, coarse in the tail.
  step(10, 300, 10);
  step(350, 1_000, 50);
  step(1_250, 3_000, 250);
  step(4_000, 10_000, 1_000);
  bounds.push(15_000, 30_000, 60_000, 600_000);
  return bounds;
}

/** The bucket bounds every file names; a reader skips a file with others. */
export const TERMINAL_HOOK_TIME_BOUNDS = bucketBounds();

type KindBuckets = Readonly<Record<string, readonly number[]>>;
/** Counts per load band, then per band of hooks held beside, then per kind. */
export type ConditionBuckets = Readonly<Record<string, Readonly<Record<string, KindBuckets>>>>;

/**
 * One UTC day of one server: per hook kind, the count in each bucket; and its untimed requests.
 * `client` and `server` split each answered time that came with the client's part: the client's
 * time before it connected, and the rest until the answer left. A file from before the split, or
 * an answer from a lane that sent no part, counts in `answered` alone. `wait` and `run` split the
 * server's part of each answer that came with the hook's run: the wait for the connection, a lane,
 * and admission, and the run from admission until the answer left. A file from before that split
 * has neither. `conditions` counts each answer that came with what surrounded it
 * (terminal-hook-conditions.ts) by both bands at once; a file from before it has none. `stages` sums
 * the named steps of each answer that came with them (terminal-hook-stage-times.ts); a file from
 * before them has none.
 */
export interface TerminalHookTimesDay {
  readonly answered: KindBuckets;
  readonly client?: KindBuckets;
  readonly server?: KindBuckets;
  readonly wait?: KindBuckets;
  readonly run?: KindBuckets;
  readonly conditions?: ConditionBuckets;
  readonly stages?: HookStageCounts;
  readonly untimed: number;
}

type ConditionCounts = Record<string, Record<string, Record<string, number[]>>>;

type DayCounts = {
  answered: Record<string, number[]>;
  client: Record<string, number[]>;
  server: Record<string, number[]>;
  wait: Record<string, number[]>;
  run: Record<string, number[]>;
  conditions: ConditionCounts;
  stages: HookStageTally;
  untimed: number;
};

function countIn(counts: Record<string, number[]>, kind: string, milliseconds: number): void {
  const buckets = (counts[kind] ??= TERMINAL_HOOK_TIME_BOUNDS.map(() => 0));
  buckets[bucketOf(milliseconds)]! += 1;
}

/** The counts per kind of one load band and one band of hooks beside, empty at first. */
function cellOf(counts: ConditionCounts, load: string, beside: string): Record<string, number[]> {
  return ((counts[load] ??= {})[beside] ??= {});
}

interface TerminalHookTimesFile {
  readonly schemaVersion: number;
  readonly bounds: readonly number[];
  readonly days: Readonly<Record<string, TerminalHookTimesDay>>;
}

export const utcDayOf = (milliseconds: number): string =>
  new Date(milliseconds).toISOString().slice(0, 10);

/** The bucket a time falls in; a time over the last bound counts in the last bucket. */
function bucketOf(milliseconds: number): number {
  const index = TERMINAL_HOOK_TIME_BOUNDS.findIndex((bound) => milliseconds <= bound);
  return index === -1 ? TERMINAL_HOOK_TIME_BOUNDS.length - 1 : index;
}

async function removeUntouched(directory: string, now: number, own: string): Promise<void> {
  for (const name of await readdir(directory)) {
    if (name === own || (!FILE.test(name) && !TEMPORARY.test(name))) continue;
    const path = resolve(directory, name);
    const modified = await stat(path).then(
      (found) => found.mtimeMs,
      () => now,
    );
    if (now - modified > TERMINAL_HOOK_TIMES_DAYS * DAY_MILLISECONDS)
      await rm(path, { force: true });
  }
}

export interface TerminalHookTimes {
  /**
   * Counts one served hook's answer time, from the client's start to the answer leaving, and,
   * when known, the client's part of it before it connected, the hook's run within the rest, what
   * surrounded it, and the steps of its run.
   */
  answered(
    kind: string,
    milliseconds: number,
    clientMilliseconds?: number,
    runMilliseconds?: number,
    conditions?: TerminalHookConditions,
    stages?: TerminalHookStages,
  ): void;
  /**
   * Counts one request the server took or declined but could not time: a decline, whose hook ran
   * in its own process; a client that left before any answer; or a client that sent no start.
   */
  untimed(): void;
  /** Writes the counts that still wait for a write, and resolves once the latest write landed. */
  flush(): Promise<void>;
  /**
   * Writes every count so far before the process exits at once, as after an overrun, which waits
   * for no `flush`. Its own temporary file keeps a write still in flight out of it.
   */
  writeBeforeExit(): void;
}

/** This server's counts in `directory`, which it creates owner-only; `now` reads the clock. */
export function terminalHookTimes(
  directory: string,
  now: () => number,
  pid: number = process.pid,
): TerminalHookTimes {
  const name = `server-${pid}-${now()}.json`;
  const days = new Map<string, DayCounts>();
  const ready = mkdir(directory, { recursive: true, mode: 0o700 }).then(() =>
    removeUntouched(directory, now(), name),
  );
  ready.catch(() => undefined);
  const today = () => {
    const at = now();
    const day = utcDayOf(at);
    let counts = days.get(day);
    if (counts === undefined) {
      counts = {
        answered: {},
        client: {},
        server: {},
        wait: {},
        run: {},
        conditions: {},
        stages: {},
        untimed: 0,
      };
      days.set(day, counts);
      const oldest = utcDayOf(at - (TERMINAL_HOOK_TIMES_DAYS - 1) * DAY_MILLISECONDS);
      for (const kept of days.keys()) if (kept < oldest) days.delete(kept);
    }
    return counts;
  };
  let writing: Promise<void> = ready.catch(() => undefined);
  const contents = () => {
    const file: TerminalHookTimesFile = {
      schemaVersion: SCHEMA_VERSION,
      bounds: TERMINAL_HOOK_TIME_BOUNDS,
      days: Object.fromEntries(days),
    };
    return `${JSON.stringify(file)}\n`;
  };
  let waiting: NodeJS.Timeout | undefined;
  const write = () => {
    clearTimeout(waiting);
    waiting = undefined;
    const bytes = contents();
    const temporary = resolve(directory, `${name}.tmp`);
    writing = writing
      .then(async () => {
        await writeFile(temporary, bytes, { mode: 0o600 });
        await rename(temporary, resolve(directory, name));
      })
      // Each write holds every count so far, so the next one carries what a failed write missed;
      // only a server whose last write failed leaves its file short.
      .catch(() => undefined);
  };
  const writeSoon = () => {
    waiting ??= setTimeout(write, TERMINAL_HOOK_TIMES_WRITE_WAIT_MS).unref();
  };
  return {
    answered(kind, milliseconds, clientMilliseconds, runMilliseconds, conditions, stages) {
      const counts = today();
      countIn(counts.answered, kind, milliseconds);
      if (conditions !== undefined)
        countIn(cellOf(counts.conditions, conditions.load, conditions.beside), kind, milliseconds);
      if (clientMilliseconds !== undefined) {
        const server = milliseconds - clientMilliseconds;
        countIn(counts.client, kind, clientMilliseconds);
        countIn(counts.server, kind, server);
        if (runMilliseconds !== undefined) {
          countIn(counts.wait, kind, server - runMilliseconds);
          countIn(counts.run, kind, runMilliseconds);
        }
      }
      if (stages !== undefined) countHookStages(counts.stages, stages);
      writeSoon();
    },
    untimed() {
      today().untimed += 1;
      writeSoon();
    },
    flush() {
      if (waiting !== undefined) write();
      return writing;
    },
    writeBeforeExit() {
      const temporary = resolve(directory, `${name}.exit.tmp`);
      try {
        mkdirSync(directory, { recursive: true, mode: 0o700 });
        writeFileSync(temporary, contents(), { mode: 0o600 });
        renameSync(temporary, resolve(directory, name));
      } catch {
        // Like a failed write above: the file keeps what the last write that landed held.
      }
    },
  };
}

/** A day's counts summed over every server's file, and the files that could not be read. */
export interface TerminalHookTimesRead {
  readonly files: number;
  readonly answered: KindBuckets;
  /** The split of the answers that came with the client's part; see `TerminalHookTimesDay`. */
  readonly client: KindBuckets;
  readonly server: KindBuckets;
  /** The split of the server's part of the answers that came with the hook's run. */
  readonly wait: KindBuckets;
  readonly run: KindBuckets;
  /** The answers that came with what surrounded them, by both bands; the rest are unknown. */
  readonly conditions: ConditionBuckets;
  /** The steps of the answers that came with them; the rest are unknown. */
  readonly stages: HookStageCounts;
  readonly untimed: number;
  readonly unreadable: readonly string[];
}

function isKindBuckets(value: unknown): value is KindBuckets {
  return (
    typeof value === "object" &&
    value !== null &&
    Object.values(value).every(
      (buckets) =>
        Array.isArray(buckets) &&
        buckets.length === TERMINAL_HOOK_TIME_BOUNDS.length &&
        buckets.every((count) => Number.isInteger(count) && count >= 0),
    )
  );
}

function isRecordOf(value: unknown, each: (entry: unknown) => boolean): boolean {
  return typeof value === "object" && value !== null && Object.values(value).every(each);
}

function isConditionBuckets(value: unknown): value is ConditionBuckets {
  return isRecordOf(value, (load) => isRecordOf(load, isKindBuckets));
}

function isDay(value: unknown): value is TerminalHookTimesDay {
  if (typeof value !== "object" || value === null) return false;
  const { answered, untimed, ...parts } = value as Record<string, unknown>;
  const { client, server, wait, run, conditions, stages } = parts;
  return (
    Number.isInteger(untimed) &&
    isKindBuckets(answered) &&
    (conditions === undefined || isConditionBuckets(conditions)) &&
    (stages === undefined || isHookStageCounts(stages)) &&
    [client, server, wait, run].every((part) => part === undefined || isKindBuckets(part))
  );
}

function addInto(sums: Record<string, number[]>, counts: KindBuckets | undefined): void {
  for (const [kind, buckets] of Object.entries(counts ?? {})) {
    const sum = (sums[kind] ??= TERMINAL_HOOK_TIME_BOUNDS.map(() => 0));
    buckets.forEach((count, index) => (sum[index]! += count));
  }
}

function sameBounds(bounds: unknown): boolean {
  return (
    Array.isArray(bounds) &&
    bounds.length === TERMINAL_HOOK_TIME_BOUNDS.length &&
    bounds.every((bound, index) => bound === TERMINAL_HOOK_TIME_BOUNDS[index])
  );
}

/** Sums `day` (YYYY-MM-DD, UTC) over the files in `directory`; a missing directory has none. */
export async function readTerminalHookTimes(
  directory: string,
  day: string,
): Promise<TerminalHookTimesRead> {
  const names = await readdir(directory).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [] as string[];
    throw error;
  });
  const answered: Record<string, number[]> = {};
  const client: Record<string, number[]> = {};
  const server: Record<string, number[]> = {};
  const wait: Record<string, number[]> = {};
  const run: Record<string, number[]> = {};
  const conditions: ConditionCounts = {};
  const stages: HookStageTally = {};
  let untimed = 0;
  let files = 0;
  const unreadable: string[] = [];
  for (const name of names.filter((found) => FILE.test(found)).sort()) {
    let file: Partial<TerminalHookTimesFile>;
    try {
      file = JSON.parse(await readFile(resolve(directory, name), "utf8")) as typeof file;
    } catch {
      unreadable.push(name);
      continue;
    }
    if (file.schemaVersion !== SCHEMA_VERSION || !sameBounds(file.bounds)) {
      unreadable.push(name);
      continue;
    }
    const counts = (file.days as Record<string, unknown> | undefined)?.[day];
    if (counts === undefined) continue;
    if (!isDay(counts)) {
      unreadable.push(name);
      continue;
    }
    files += 1;
    untimed += counts.untimed;
    addInto(answered, counts.answered);
    addInto(client, counts.client);
    addInto(server, counts.server);
    addInto(wait, counts.wait);
    addInto(run, counts.run);
    for (const [load, besides] of Object.entries(counts.conditions ?? {}))
      for (const [beside, kinds] of Object.entries(besides))
        addInto(cellOf(conditions, load, beside), kinds);
    addHookStageCounts(stages, counts.stages ?? {});
  }
  return { files, answered, client, server, wait, run, conditions, stages, untimed, unreadable };
}

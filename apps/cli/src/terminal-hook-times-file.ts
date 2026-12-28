// The files that hold the times of whole terminal hooks (resident-context-socket.md#hook-times):
// their place, their names, what each holds, and how one UTC day is read from them. Each server
// process writes its own (terminal-hook-times.ts), so a day's report sums every file.
import { readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { TERMINAL_HOOK_CONDITION_UNKNOWN } from "./terminal-hook-conditions.js";
import {
  addHookStageCounts,
  isHookStageCounts,
  type HookStageCounts,
  type HookStageTally,
} from "./terminal-hook-stage-times.js";

/** The directory, beside the socket, that holds one file per server process. */
export const TERMINAL_HOOK_TIMES_DIRECTORY = "hook-times";
/** The name of one server's file. */
export const TERMINAL_HOOK_TIMES_FILE = /^server-\d{1,10}-\d{1,16}\.json$/u;
export const TERMINAL_HOOK_TIMES_SCHEMA_VERSION = 1;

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
/** The sums of the runs' steps per band of hooks held beside. */
export type StagesBeside = Readonly<Record<string, HookStageCounts>>;

/**
 * One UTC day of one server: per hook kind, the count in each bucket; and its untimed requests.
 * `client` and `server` split each answered time that came with the client's part: the client's
 * time before it connected, and the rest until the answer left. A file from before the split, or
 * an answer from a lane that sent no part, counts in `answered` alone. `wait` and `run` split the
 * server's part of each answer that came with the hook's run: the wait for the connection, a lane,
 * and admission, and the run from admission until the answer left. A file from before that split
 * has neither. `conditions` counts each answer that came with what surrounded it
 * (terminal-hook-conditions.ts) by both bands at once; a file from before it has none.
 * `stagesBeside` sums the named steps of each answer that came with them
 * (terminal-hook-stage-times.ts) per band of hooks beside. A file from before that split has their
 * sums as `stages`, whose hooks beside are unknown; one from before the steps has neither.
 */
export interface TerminalHookTimesDay {
  readonly answered: KindBuckets;
  readonly client?: KindBuckets;
  readonly server?: KindBuckets;
  readonly wait?: KindBuckets;
  readonly run?: KindBuckets;
  readonly conditions?: ConditionBuckets;
  readonly stages?: HookStageCounts;
  readonly stagesBeside?: StagesBeside;
  readonly untimed: number;
}

/** The counts of a `ConditionBuckets` while they still grow. */
export type ConditionCounts = Record<string, Record<string, Record<string, number[]>>>;

/** The counts per kind of one load band and one band of hooks beside, empty at first. */
export function conditionCell(
  counts: ConditionCounts,
  load: string,
  beside: string,
): Record<string, number[]> {
  return ((counts[load] ??= {})[beside] ??= {});
}

export interface TerminalHookTimesFile {
  readonly schemaVersion: number;
  readonly bounds: readonly number[];
  readonly days: Readonly<Record<string, TerminalHookTimesDay>>;
}

export const utcDayOf = (milliseconds: number): string =>
  new Date(milliseconds).toISOString().slice(0, 10);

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
  /** The steps of the answers that came with them, by the hooks beside; the rest are unknown. */
  readonly stagesBeside: StagesBeside;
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
  const { client, server, wait, run, conditions, stages, stagesBeside } = parts;
  return (
    Number.isInteger(untimed) &&
    isKindBuckets(answered) &&
    (conditions === undefined || isConditionBuckets(conditions)) &&
    (stages === undefined || isHookStageCounts(stages)) &&
    (stagesBeside === undefined || isRecordOf(stagesBeside, isHookStageCounts)) &&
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
  const stagesBeside: Record<string, HookStageTally> = {};
  let untimed = 0;
  let files = 0;
  const unreadable: string[] = [];
  for (const name of names.filter((found) => TERMINAL_HOOK_TIMES_FILE.test(found)).sort()) {
    let file: Partial<TerminalHookTimesFile>;
    try {
      file = JSON.parse(await readFile(resolve(directory, name), "utf8")) as typeof file;
    } catch {
      unreadable.push(name);
      continue;
    }
    if (file.schemaVersion !== TERMINAL_HOOK_TIMES_SCHEMA_VERSION || !sameBounds(file.bounds)) {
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
        addInto(conditionCell(conditions, load, beside), kinds);
    const besideUnknown = { [TERMINAL_HOOK_CONDITION_UNKNOWN]: counts.stages ?? {} };
    for (const part of [besideUnknown, counts.stagesBeside ?? {}])
      for (const [beside, sums] of Object.entries(part))
        if (Object.keys(sums).length > 0) addHookStageCounts((stagesBeside[beside] ??= {}), sums);
  }
  return {
    files,
    answered,
    client,
    server,
    wait,
    run,
    conditions,
    stagesBeside,
    untimed,
    unreadable,
  };
}

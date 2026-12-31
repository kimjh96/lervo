// The outside timer of whole terminal hooks (resident-context-socket.md#hook-times): each UTC day,
// how many hooks of each kind the context server answered within each fixed time bucket, and how
// many requests it took or declined but could not time. No event records a hook's
// time: an event per tool hook would add about 65,000 events a day to an append-only store that
// gets about 7,500, so the counts live in small files beside the socket instead.
//
// Each server process writes only its own file (terminal-hook-times-file.ts), so a server that
// overlaps its replacement never writes the other's counts. Files untouched for the kept days are
// removed when a server starts.
import { mkdir, readdir, rm, stat } from "node:fs/promises";
import { resolve } from "node:path";

import { gatheredFile, type GatheredFile } from "./terminal-context-gathered-file.js";
import {
  TERMINAL_HOOK_CONDITION_UNKNOWN,
  type TerminalHookConditions,
} from "./terminal-hook-conditions.js";
import {
  countHookStages,
  type HookStageTally,
  type TerminalHookStages,
} from "./terminal-hook-stage-times.js";
import {
  conditionCell,
  TERMINAL_HOOK_TIME_BOUNDS,
  TERMINAL_HOOK_TIMES_FILE,
  TERMINAL_HOOK_TIMES_SCHEMA_VERSION,
  utcDayOf,
  type ConditionCounts,
  type TerminalHookTimesFile,
} from "./terminal-hook-times-file.js";

/** How many UTC days a file keeps, and how long an untouched file stays. */
const TERMINAL_HOOK_TIMES_DAYS = 14;
const DAY_MILLISECONDS = 86_400_000;
const TEMPORARY = /^server-\d{1,10}-\d{1,16}\.json(?:\.exit)?\.tmp$/u;

/** One UTC day's counts while this server still adds to them. */
type DayCounts = {
  answered: Record<string, number[]>;
  client: Record<string, number[]>;
  server: Record<string, number[]>;
  wait: Record<string, number[]>;
  run: Record<string, number[]>;
  conditions: ConditionCounts;
  stagesBeside: Record<string, HookStageTally>;
  untimed: number;
};

function countIn(counts: Record<string, number[]>, kind: string, milliseconds: number): void {
  const buckets = (counts[kind] ??= TERMINAL_HOOK_TIME_BOUNDS.map(() => 0));
  buckets[bucketOf(milliseconds)]! += 1;
}

/** The bucket a time falls in; a time over the last bound counts in the last bucket. */
function bucketOf(milliseconds: number): number {
  const index = TERMINAL_HOOK_TIME_BOUNDS.findIndex((bound) => milliseconds <= bound);
  return index === -1 ? TERMINAL_HOOK_TIME_BOUNDS.length - 1 : index;
}

async function removeUntouched(directory: string, now: number, own: string): Promise<void> {
  for (const name of await readdir(directory)) {
    if (name === own || (!TERMINAL_HOOK_TIMES_FILE.test(name) && !TEMPORARY.test(name))) continue;
    const path = resolve(directory, name);
    const modified = await stat(path).then(
      (found) => found.mtimeMs,
      () => now,
    );
    if (now - modified > TERMINAL_HOOK_TIMES_DAYS * DAY_MILLISECONDS)
      await rm(path, { force: true });
  }
}

export interface TerminalHookTimes extends Pick<GatheredFile, "flush" | "writeBeforeExit"> {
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
        stagesBeside: {},
        untimed: 0,
      };
      days.set(day, counts);
      const oldest = utcDayOf(at - (TERMINAL_HOOK_TIMES_DAYS - 1) * DAY_MILLISECONDS);
      for (const kept of days.keys()) if (kept < oldest) days.delete(kept);
    }
    return counts;
  };
  const contents = () => {
    const held: TerminalHookTimesFile = {
      schemaVersion: TERMINAL_HOOK_TIMES_SCHEMA_VERSION,
      bounds: TERMINAL_HOOK_TIME_BOUNDS,
      days: Object.fromEntries(days),
    };
    return `${JSON.stringify(held)}\n`;
  };
  const file = gatheredFile({ directory, name, temporary: name, contents, ready });
  return {
    answered(kind, milliseconds, clientMilliseconds, runMilliseconds, conditions, stages) {
      const counts = today();
      countIn(counts.answered, kind, milliseconds);
      if (conditions !== undefined)
        countIn(
          conditionCell(counts.conditions, conditions.load, conditions.beside),
          kind,
          milliseconds,
        );
      if (clientMilliseconds !== undefined) {
        const server = milliseconds - clientMilliseconds;
        countIn(counts.client, kind, clientMilliseconds);
        countIn(counts.server, kind, server);
        if (runMilliseconds !== undefined) {
          countIn(counts.wait, kind, server - runMilliseconds);
          countIn(counts.run, kind, runMilliseconds);
        }
      }
      if (stages !== undefined) {
        const beside = conditions?.beside ?? TERMINAL_HOOK_CONDITION_UNKNOWN;
        countHookStages((counts.stagesBeside[beside] ??= {}), stages);
      }
      file.changed();
    },
    untimed() {
      today().untimed += 1;
      file.changed();
    },
    flush: file.flush,
    writeBeforeExit: file.writeBeforeExit,
  };
}

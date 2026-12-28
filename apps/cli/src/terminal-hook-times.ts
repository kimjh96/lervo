// The outside timer of whole terminal hooks (resident-context-socket.md#hook-times): each UTC day,
// how many hooks of each kind the context server answered within each fixed time bucket, and how
// many requests it took or declined but could not time. No event records a hook's
// time: an event per tool hook would add about 65,000 events a day to an append-only store that
// gets about 7,500, so the counts live in small files beside the socket instead.
//
// Each server process writes only its own file (terminal-hook-times-file.ts), so a server that
// overlaps its replacement never writes the other's counts. Files untouched for the kept days are
// removed when a server starts.
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { mkdir, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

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
/**
 * How long the first unwritten count waits for others before one write carries them all. It bounds
 * a server's writes by the time it runs, not by its hooks, and what a forced kill loses.
 */
const TERMINAL_HOOK_TIMES_WRITE_WAIT_MS = 10_000;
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
        stagesBeside: {},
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
      schemaVersion: TERMINAL_HOOK_TIMES_SCHEMA_VERSION,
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

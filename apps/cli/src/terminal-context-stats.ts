// The context server's counts since it started, kept beside its socket so a canary can tell
// whether hooks were served, by which lane, and why any were declined (resident-context-socket.md).
// It holds counts and times only.
import { readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import type { TerminalContextLaneSlot } from "./terminal-context-holding.js";

export const TERMINAL_CONTEXT_STATS_FILE = "context-stats.json";

/** The answer latencies kept per kind, from which the stats file reports percentiles. */
const ANSWER_SAMPLES = 100;
/** The busy declines kept with every slot's holder (ADR-0816). */
const BUSY_DECLINE_SAMPLES = 100;
/** A phase or work list a lane did not report in time. */
const UNKNOWN = "unknown";

/** The holder a busy decline's tally counts for a slot: `<kind>:<phase>`, or its state. */
function holderKey(slot: TerminalContextLaneSlot): string {
  if (slot.state !== "holding") return slot.state;
  return `${slot.holding.kind}:${slot.holding.phase ?? UNKNOWN}`;
}
/** A temporary file this old belongs to a writer that exited between its write and its rename. */
const STALE_TEMPORARY_MILLISECONDS = 60_000;
const TEMPORARY = /^context-stats\.json\.\d{1,10}\.tmp$/u;

function percentile(sorted: readonly number[], fraction: number): number {
  return Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))]!);
}

/** Removes what earlier servers left between a write and its rename; their exit cut it short. */
async function removeStaleTemporaries(directory: string, now: number): Promise<void> {
  for (const name of await readdir(directory)) {
    if (!TEMPORARY.test(name) || name === `context-stats.json.${process.pid}.tmp`) continue;
    const path = resolve(directory, name);
    const modified = await stat(path).then(
      (found) => found.mtimeMs,
      () => now,
    );
    if (now - modified > STALE_TEMPORARY_MILLISECONDS) await rm(path, { force: true });
  }
}

export interface TerminalContextStats {
  /** Notes a request's outcome; a served one names the lane that ran it. */
  outcome(
    outcome: string,
    request?: { kind: string; launcher?: string | undefined; lane?: number },
  ): void;
  answered(kind: string, milliseconds: number): void;
  /**
   * Notes what held each slot, the server as lane 1, when a hook of `kind` was declined busy at
   * epoch milliseconds `at`.
   */
  busyDecline(kind: string, slots: readonly TerminalContextLaneSlot[], at: number): void;
  /** Notes a lane process that started: on an overflow, or as a restart. */
  started(lane: number): void;
  /** Notes a lane that ended: retired as unused, or exited after an overrun or a crash. */
  ended(lane: number, exit: "retired" | "exited"): void;
  /** Resolves once the latest write landed, so an exit never cuts one short. */
  flush(): Promise<void>;
}

/** Writes the stats file in `directory`, the store; `lanes` is the most that may run. */
export function terminalContextStats(
  runtime: string,
  lanes: number,
  directory: string,
): TerminalContextStats {
  const stats = {
    schemaVersion: 1,
    runtime,
    pid: process.pid,
    startedAt: new Date().toISOString(),
    lanes,
    served: 0,
    /** Served hooks by the launcher that sent them: the host's or a repository's copy. */
    servedBy: {} as Record<string, number>,
    /** Served hooks by kind: `prompt`, `stop`, or `tool`. */
    servedKinds: {} as Record<string, number>,
    /** Served hooks by the lane that ran them; `1` is the server itself. */
    servedLanes: {} as Record<string, number>,
    /** Lane process starts by lane: each overflow start and each restart. */
    laneStarts: {} as Record<string, number>,
    /** Lanes that exited on their own, after an overrun or a crash, by lane. */
    laneExits: {} as Record<string, number>,
    /** Lanes that the server stopped as unused, by lane. */
    laneRetirements: {} as Record<string, number>,
    declined: {} as Record<string, number>,
    /**
     * What held each slot at a `busy` decline (ADR-0816). `holders` and `work` count per lane:
     * the holder as `<kind>:<phase>` or the lane's state, and each work name it ran, `unknown`
     * where a lane did not answer in time. `recent` keeps the latest 100 declines whole.
     */
    busyDeclines: {
      count: 0,
      holders: {} as Record<string, Record<string, number>>,
      work: {} as Record<string, Record<string, number>>,
      recent: [] as { at: string; kind: string; slots: TerminalContextLaneSlot[] }[],
    },
    lastServedAt: null as string | null,
    /**
     * Milliseconds from the client's start to the answer, by kind, over the latest 100 answers:
     * what the provider waited for, without the records that follow an early answer.
     */
    answerMilliseconds: {} as Record<
      string,
      { count: number; p50: number; p95: number; last: number }
    >,
  };
  void removeStaleTemporaries(directory, Date.now()).catch(() => undefined);
  const samples = new Map<string, number[]>();
  const count = (counts: Record<string, number>, key: string) => {
    counts[key] = (counts[key] ?? 0) + 1;
  };
  let writing = Promise.resolve();
  const write = () => {
    const bytes = `${JSON.stringify(stats)}\n`;
    const temporary = resolve(directory, `${TERMINAL_CONTEXT_STATS_FILE}.${process.pid}.tmp`);
    writing = writing
      .then(async () => {
        // Owner-only whatever mask a served hook applied meanwhile.
        await writeFile(temporary, bytes, { mode: 0o600 });
        await rename(temporary, resolve(directory, TERMINAL_CONTEXT_STATS_FILE));
      })
      .catch(() => undefined);
  };
  return {
    outcome(outcome, request) {
      if (outcome === "served") {
        stats.served += 1;
        count(stats.servedBy, request?.launcher ?? "unknown");
        count(stats.servedKinds, request?.kind ?? "prompt");
        count(stats.servedLanes, String(request?.lane ?? 1));
        stats.lastServedAt = new Date().toISOString();
      } else count(stats.declined, outcome);
      write();
    },
    answered(kind, milliseconds) {
      const kept = [...(samples.get(kind) ?? []), milliseconds].slice(-ANSWER_SAMPLES);
      samples.set(kind, kept);
      const sorted = [...kept].sort((left, right) => left - right);
      stats.answerMilliseconds[kind] = {
        count: (stats.answerMilliseconds[kind]?.count ?? 0) + 1,
        p50: percentile(sorted, 0.5),
        p95: percentile(sorted, 0.95),
        last: Math.round(milliseconds),
      };
      write();
    },
    busyDecline(kind, slots, at) {
      const declines = stats.busyDeclines;
      declines.count += 1;
      for (const slot of slots) {
        const lane = String(slot.lane);
        count((declines.holders[lane] ??= {}), holderKey(slot));
        if (slot.state !== "holding") continue;
        const work = (declines.work[lane] ??= {});
        if (slot.holding.work === null) count(work, UNKNOWN);
        else for (const name of slot.holding.work) count(work, name);
      }
      declines.recent = [
        ...declines.recent,
        { at: new Date(at).toISOString(), kind, slots: [...slots] },
      ].slice(-BUSY_DECLINE_SAMPLES);
      write();
    },
    started(lane) {
      count(stats.laneStarts, String(lane));
      write();
    },
    ended(lane, exit) {
      count(exit === "retired" ? stats.laneRetirements : stats.laneExits, String(lane));
      write();
    },
    flush: () => writing,
  };
}

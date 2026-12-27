// How one measurement counts what its scopes cost. It hears runs open and settle and Git processes
// start; which async context they belong to is the observation's concern.
import { performance, type EventLoopUtilization } from "node:perf_hooks";

/** One scope's inclusive cost: nested scopes are also counted in their parents. */
export interface ProcessCostScope {
  calls: number;
  wallMilliseconds: number;
  /** Process-wide user plus system CPU while the scope ran, including concurrent work. */
  cpuMicroseconds: number;
  /**
   * How long the process's main thread had work while the scope ran, concurrent work included.
   * Far more of it than CPU says the thread waited for a turn on a core or in a blocking call.
   */
  loopActiveMilliseconds: number;
  /** Git processes started inside the scope, by Git subcommand. */
  gitProcesses: Record<string, number>;
}

/** Counts and code-defined scope names only; no path, argument, or output is retained. */
export interface ProcessCostSnapshot {
  gitProcesses: number;
  scopes: Record<string, ProcessCostScope>;
}

/** One scope's inclusive cost so far; a run of it still open counts with its time until now. */
export interface ProcessCostScopeSoFar {
  calls: number;
  wallMicroseconds: number;
  /** Process-wide user plus system CPU while the scope ran, including concurrent work. */
  cpuMicroseconds: number;
}

/** What a measured run cost until it was read, which may be before the run settled. */
export interface ProcessCostSoFar {
  wallMicroseconds: number;
  cpuMicroseconds: number;
  /** The part of the wall time in which at least one scope was open; the rest has no name. */
  scopedMicroseconds: number;
  scopes: Record<string, ProcessCostScopeSoFar>;
}

/** A run of a scope that has not settled, as the measurement it belongs to reads it. */
export interface OpenScopeRun {
  readonly scope: string;
  readonly startedAt: number;
  readonly cpuBefore: NodeJS.CpuUsage;
  readonly loopBefore: EventLoopUtilization;
}

interface ScopeTally {
  calls: number;
  wallMilliseconds: number;
  cpuMicroseconds: number;
  loopActiveMilliseconds: number;
  gitProcesses: Map<string, number>;
}

/** What one settled run of a scope cost. */
export interface SettledScopeCost {
  wallMilliseconds: number;
  cpuMicroseconds: number;
  loopActiveMilliseconds: number;
}

export interface CostTally {
  /** Keeps `run` readable until it settles, for `soFar`. */
  open(run: OpenScopeRun): void;
  /** Counts `run`, which need not have been opened here, with its whole cost. */
  settle(run: OpenScopeRun, cost: SettledScopeCost): void;
  gitProcess(scope: string, subcommand: string): void;
  snapshot(): ProcessCostSnapshot;
  /** Settled and open scopes alike, and how long any of them was open. */
  soFar(): Pick<ProcessCostSoFar, "scopedMicroseconds" | "scopes">;
}

/** The name a scope or subcommand is counted under once its bound is reached. */
export const OVERFLOW = "other";
export const MAXIMUM_SCOPES = 256;
const MAXIMUM_SUBCOMMANDS = 48;

/** A report object without a prototype, so no key can shadow or reach `Object.prototype`. */
function record<T>(entries: Iterable<readonly [string, T]>): Record<string, T> {
  const value = Object.create(null) as Record<string, T>;
  for (const [key, item] of entries) value[key] = item;
  return value;
}

export function createTally(): CostTally {
  let gitProcesses = 0;
  const scopes = new Map<string, ScopeTally>();
  const open = new Set<OpenScopeRun>();
  /** Time with a scope open, up to when the last open one settled; `scopedSince` starts the next. */
  let scopedMilliseconds = 0;
  let scopedSince = 0;
  const scope = (name: string) => {
    const key = scopes.has(name) || scopes.size < MAXIMUM_SCOPES ? name : OVERFLOW;
    let entry = scopes.get(key);
    if (entry === undefined) {
      entry = {
        calls: 0,
        wallMilliseconds: 0,
        cpuMicroseconds: 0,
        loopActiveMilliseconds: 0,
        gitProcesses: new Map(),
      };
      scopes.set(key, entry);
    }
    return entry;
  };
  return {
    open(run) {
      if (open.size === 0) scopedSince = run.startedAt;
      open.add(run);
    },
    settle(run, cost) {
      if (open.delete(run) && open.size === 0)
        scopedMilliseconds += run.startedAt + cost.wallMilliseconds - scopedSince;
      const entry = scope(run.scope);
      entry.calls += 1;
      entry.wallMilliseconds += cost.wallMilliseconds;
      entry.cpuMicroseconds += cost.cpuMicroseconds;
      entry.loopActiveMilliseconds += cost.loopActiveMilliseconds;
    },
    soFar() {
      const now = performance.now();
      const read = new Map<string, ProcessCostScopeSoFar>();
      const add = (name: string, calls: number, wall: number, cpu: number) => {
        const known = read.has(name) || read.size < MAXIMUM_SCOPES;
        const entry = read.get(known ? name : OVERFLOW) ?? {
          calls: 0,
          wallMicroseconds: 0,
          cpuMicroseconds: 0,
        };
        entry.calls += calls;
        entry.wallMicroseconds += Math.round(wall * 1_000);
        entry.cpuMicroseconds += cpu;
        read.set(known ? name : OVERFLOW, entry);
      };
      for (const [name, entry] of scopes)
        // A scope that only started Git processes has not settled; its open run is added below.
        if (entry.calls > 0) add(name, entry.calls, entry.wallMilliseconds, entry.cpuMicroseconds);
      for (const run of open) {
        const cpu = process.cpuUsage(run.cpuBefore);
        add(run.scope, 1, now - run.startedAt, cpu.user + cpu.system);
      }
      const scoped = scopedMilliseconds + (open.size === 0 ? 0 : now - scopedSince);
      return { scopedMicroseconds: Math.round(scoped * 1_000), scopes: record(read) };
    },
    gitProcess(name, subcommand) {
      gitProcesses += 1;
      const counts = scope(name).gitProcesses;
      const key =
        counts.has(subcommand) || counts.size < MAXIMUM_SUBCOMMANDS ? subcommand : OVERFLOW;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    },
    snapshot: () => ({
      gitProcesses,
      scopes: record(
        [...scopes].map(([name, entry]) => [
          name,
          {
            calls: entry.calls,
            wallMilliseconds: Math.round(entry.wallMilliseconds),
            cpuMicroseconds: entry.cpuMicroseconds,
            loopActiveMilliseconds: Math.round(entry.loopActiveMilliseconds),
            gitProcesses: record(entry.gitProcesses),
          },
        ]),
      ),
    }),
  };
}

// What surrounded a served hook when its answer left (resident-context-socket.md#hook-times): the
// host's load, and how many other hooks the server and its lanes held beside it. A hook over its
// target on an idle host with nothing beside it is Lervo's own time; one beside others, or on a
// loaded host, may not be. Each value is a named band, so a day's answers can be counted by both.

/** Ascending upper bounds of the load bands, in one-minute load average per logical core. */
const LOAD_PER_CORE_BOUNDS = [1, 2, 3, 4] as const;

/** The band of a condition that could not be read; it is never counted as any other band. */
export const TERMINAL_HOOK_CONDITION_UNKNOWN = "unknown";

/** Orders the bands of one condition by the number each starts with, the unknown one last. */
export function ascendingConditionBands(left: string, right: string): number {
  const rank = (band: string) =>
    band === TERMINAL_HOOK_CONDITION_UNKNOWN ? Number.POSITIVE_INFINITY : Number.parseInt(band, 10);
  return left === right ? 0 : rank(left) - rank(right);
}

/** The band of each condition of one answer. */
export interface TerminalHookConditions {
  /** Load per core, above the first number and at most the second, as `1-2`; `4+` is above 4. */
  readonly load: string;
  /** The most other hooks held at one moment while this one held its slot, as `0`. */
  readonly beside: string;
}

function loadBand(perCore: number): string {
  const index = LOAD_PER_CORE_BOUNDS.findIndex((bound) => perCore <= bound);
  if (index === -1) return `${LOAD_PER_CORE_BOUNDS.at(-1)}+`;
  return `${index === 0 ? 0 : LOAD_PER_CORE_BOUNDS[index - 1]}-${LOAD_PER_CORE_BOUNDS[index]}`;
}

export interface TerminalHookConditionsReader {
  /** Lane `lane`, 1 for the server itself, took a hook: call it once the lane counts as held. */
  taken(lane: number): void;
  /** The conditions of the hook `lane` holds, as its answer leaves. */
  at(lane: number): TerminalHookConditions;
}

/**
 * Reads the conditions of the hooks of one server. The number of held slots only grows when a hook
 * is taken, so looking then sees the most that every held hook had beside it, without a timer.
 */
export function terminalHookConditions(ports: {
  /** The lanes that hold a hook now, 1 for the server itself. */
  held: () => readonly number[];
  /** The one-, five- and fifteen-minute load averages, as `os.loadavg` returns them. */
  readLoad: () => readonly number[];
  /** The host's logical cores, as `os.availableParallelism` returns them. */
  readCores: () => number;
}): TerminalHookConditionsReader {
  const most = new Map<number, number>();
  const load = () => {
    try {
      const perCore = (ports.readLoad()[0] ?? Number.NaN) / ports.readCores();
      return Number.isFinite(perCore) ? loadBand(perCore) : TERMINAL_HOOK_CONDITION_UNKNOWN;
    } catch {
      return TERMINAL_HOOK_CONDITION_UNKNOWN;
    }
  };
  return {
    taken(lane) {
      most.set(lane, 0);
      const held = ports.held();
      for (const each of held) most.set(each, Math.max(most.get(each) ?? 0, held.length - 1));
    },
    at: (lane) => ({
      load: load(),
      beside: String(most.get(lane) ?? TERMINAL_HOOK_CONDITION_UNKNOWN),
    }),
  };
}

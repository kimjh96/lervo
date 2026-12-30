import {
  CONTINUITY_RETRY_MILLISECONDS,
  type ConvergenceContinuity,
} from "./convergence-continuity.js";
import type { ResidentProgress } from "./resident-progress.js";

/**
 * When continuity looks again after a turn: its own next reconciliation, never sooner than a
 * second, or the retry bound when it reported none it could keep (no state after a busy lock, or
 * an unreadable moment). A state with no time-based input left has no deadline (ADR-0602).
 */
export function continuityTurnDueAt(
  state: { nextReconcileAt: string | null } | null,
  now: number,
): number | null {
  if (state === null) return now + CONTINUITY_RETRY_MILLISECONDS;
  if (state.nextReconcileAt === null) return null;
  const at = Date.parse(state.nextReconcileAt);
  return Number.isFinite(at) ? Math.max(now + 1_000, at) : now + CONTINUITY_RETRY_MILLISECONDS;
}

/**
 * ADR-0470 continuity turns for one resident, one at a time. ADR-0602: each turn reports
 * continuity's own next reconciliation as the resident's deadline (continuityTurnDueAt). A forced
 * turn asked for while one runs runs again after it, so a Hub change is never folded into a turn
 * that read the Hub before it. A cycle and a turn take the same worker lock, so while the cycle
 * does its work (`whileCycleWorks`) no turn runs: one asked for meanwhile runs when the cycle ends
 * (`afterCycle`), and one already running ends first, or the cycle gives way to it. A turn that met
 * another process's lock looks again with backoff from the retry bound. A held repository
 * (ADR-0561) runs no turn.
 */
export function residentContinuityTurns(input: {
  continuity: ConvergenceContinuity | undefined;
  signal: AbortSignal;
  held: () => Promise<boolean>;
  /** A turn also runs outside a cycle, so it counts as a step of its own. */
  progress?: ResidentProgress;
  onDue: (at: number | null) => void;
  onFailure: (error: unknown) => void;
}): {
  run(options?: { force?: boolean }): Promise<void>;
  /**
   * Runs a cycle's work once the turn in flight has ended, and keeps new turns for after it. The
   * cycle holds the host's slot, so `ends` says how long it may wait: whether that turn ended in
   * time. When it did not, no work runs and the answer is null.
   */
  whileCycleWorks<T>(
    work: () => Promise<T>,
    ends: (turn: Promise<void>) => Promise<boolean>,
  ): Promise<T | null>;
  afterCycle(): void;
  settled(): Promise<void>;
} {
  let running: Promise<void> | null = null;
  let forceAgain = false;
  let cycleWorks = false;
  let afterCycle: { force: boolean } | null = null;
  let busyStreak = 0;
  const run = (options: { force?: boolean } = {}): Promise<void> => {
    const continuity = input.continuity;
    if (continuity === undefined || input.signal.aborted) return Promise.resolve();
    if (cycleWorks) {
      afterCycle = { force: options.force === true || afterCycle?.force === true };
      return Promise.resolve();
    }
    if (running !== null) {
      if (options.force === true) forceAgain = true;
      return running;
    }
    const step = input.progress?.begin();
    running = input
      .held()
      .then(async (held) => {
        if (held) return;
        const outcome = await continuity.turn({
          signal: input.signal,
          ...(options.force === true ? { force: true } : {}),
        });
        if (outcome.status !== "busy") {
          busyStreak = 0;
          input.onDue(continuityTurnDueAt(outcome.state, Date.now()));
        } else {
          busyStreak = Math.min(busyStreak + 1, 16);
          input.onDue(
            Date.now() +
              Math.min(4 * 60 * 60_000, CONTINUITY_RETRY_MILLISECONDS * 2 ** (busyStreak - 1)),
          );
        }
      })
      .then(
        () => undefined,
        (error: unknown) => {
          if (!input.signal.aborted) input.onFailure(error);
        },
      )
      .finally(() => {
        step?.end();
        running = null;
      })
      .then(() => {
        if (!forceAgain) return;
        forceAgain = false;
        return run({ force: true });
      });
    return running;
  };
  const settled = async () => {
    while (running !== null) await running;
  };
  return {
    run,
    whileCycleWorks: async (work, ends) => {
      cycleWorks = true;
      try {
        if (running !== null && !(await ends(settled()))) return null;
        return await work();
      } finally {
        cycleWorks = false;
      }
    },
    afterCycle: () => {
      if (afterCycle === null) return;
      const options = afterCycle;
      afterCycle = null;
      void run(options);
    },
    settled,
  };
}

/** One piece of a resident's work, from its start to its end. */
export interface ResidentStep {
  /** The step passed one of its boundaries, so it is not stuck before it. */
  moved(): void;
  /** The step waits its turn behind other repositories until it next moves. */
  waiting(): void;
  end(): void;
}

/** When one resident was last known to move. */
export interface ResidentProgress {
  begin(): ResidentStep;
  movedAt(): Date;
}

/**
 * A resident's timers keep firing while a step of its work never ends, so a timer proves only that
 * the process turns. This tells a stuck step from one that waits its turn: a resident with no step,
 * or whose steps all wait for the host's full-cycle admission, moves now; otherwise it moved when
 * the step that has been still the longest last passed a boundary.
 */
export function residentProgress(now: () => number): ResidentProgress {
  const steps = new Set<{ at: number; waiting: boolean }>();
  return {
    begin: () => {
      const step = { at: now(), waiting: false };
      steps.add(step);
      return {
        moved: () => {
          step.at = now();
          step.waiting = false;
        },
        waiting: () => {
          step.waiting = true;
        },
        end: () => void steps.delete(step),
      };
    },
    movedAt: () => {
      const working = [...steps].filter((step) => !step.waiting).map((step) => step.at);
      return new Date(Math.min(now(), ...working));
    },
  };
}

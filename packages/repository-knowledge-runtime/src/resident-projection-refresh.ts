import type { ResidentFailureSubject } from "./loop-options.js";
import type { ResidentProjectionRefresh } from "./resident-projection-fence.js";

/**
 * One read-only projection refresh. A failure goes to `onFailure` as `health_refresh`; the promise
 * resolves to whether it succeeded, so a caller records only a refresh that happened.
 */
export function reportedRefresh(
  refreshHealth: ((movedAt: Date, ended: AbortSignal) => Promise<void>) | undefined,
  progress: { movedAt(): Date },
  signal: AbortSignal,
  onFailure: (error: unknown, subject: ResidentFailureSubject) => void,
): () => Promise<boolean> {
  return async () => {
    if (refreshHealth === undefined || signal.aborted) return false;
    try {
      await refreshHealth(progress.movedAt(), signal);
      return true;
    } catch (error) {
      if (!signal.aborted) onFailure(error, "health_refresh");
      return false;
    }
  };
}

/** The resident's offers of a refresh. Nothing waits for one but the resident's stop. */
export interface ResidentProjectionOffers {
  offer(options?: { ageOnly?: boolean }): void;
  settled(): Promise<void>;
}

/**
 * One offer at a time (ADR-1110). A refresh can take long, and also waits behind the refreshes of
 * other repositories, so a cycle offers one and goes on. A change offered meanwhile is offered once
 * more afterwards, however many there were, so a cycle's result is never missed; an age-only offer
 * asks for no more than the refresh under way already gives.
 */
export function residentProjectionOffers(input: {
  refresher: ResidentProjectionRefresh;
  signal: AbortSignal;
  onDue: (at: number | null) => void;
}): ResidentProjectionOffers {
  let current: Promise<void> | null = null;
  let again = false;
  const run = async (first: { ageOnly?: boolean }) => {
    let options = first;
    try {
      do {
        again = false;
        await input.refresher(options);
        input.onDue(input.refresher.nextDueAt(options));
        options = {};
      } while (again && !input.signal.aborted);
    } finally {
      // Cleared in the same turn as the last check, so no offer lands in between.
      current = null;
    }
  };
  return {
    offer: (options = {}) => {
      if (current === null) current = run(options);
      else if (options.ageOnly !== true) again = true;
    },
    settled: async () => {
      await current;
    },
  };
}

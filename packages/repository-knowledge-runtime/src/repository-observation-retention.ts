import { resolve } from "node:path";

/**
 * ADR-0715: how long a resident keeps one repository's observation across cycles. The observation
 * is fenced by the repository digest and the latest materialization (ADR-0486); this bound also
 * limits how long an input outside that fence can stay unread.
 */
export const RETAINED_OBSERVATION_MAXIMUM_AGE_MILLISECONDS = 30 * 60_000;
/** Repositories one process keeps an observation for: a host serves a few, each with a view. */
const MAXIMUM_RETAINED_OBSERVATIONS = 8;

interface Retained<T> {
  key: string;
  observedAt: number;
  observation: T;
}

/**
 * One current observation per repository root, kept for the life of the process. A key that
 * differs, an observation older than the bound, or a clock that moved back reads as absent.
 */
export function repositoryObservationRetention<T>() {
  const retained = new Map<string, Retained<T>>();
  return {
    read(root: string, key: string, now: number): T | null {
      const entry = retained.get(resolve(root));
      if (
        entry === undefined ||
        entry.key !== key ||
        now < entry.observedAt ||
        now - entry.observedAt >= RETAINED_OBSERVATION_MAXIMUM_AGE_MILLISECONDS
      )
        return null;
      return entry.observation;
    },
    keep(root: string, key: string, observation: T, now: number): void {
      const path = resolve(root);
      retained.delete(path);
      retained.set(path, { key, observedAt: now, observation });
      while (retained.size > MAXIMUM_RETAINED_OBSERVATIONS)
        retained.delete(retained.keys().next().value!);
    },
    forget(root: string): void {
      retained.delete(resolve(root));
    },
  };
}

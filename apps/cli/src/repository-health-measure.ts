import type {
  RepositoryHealthMeasureV1,
  RepositoryHealthProjectionV1,
} from "@lervo/application-contract";

export function unknownHealthMeasure<T>(
  reason: string,
  source: string[] = [".lervo/state/repository-health.json"],
): RepositoryHealthMeasureV1<T> {
  return {
    value: null,
    observedAt: null,
    source,
    coverage: "unknown",
    status: "unknown",
    reason,
    validUntil: null,
  };
}

export function unknownRepositoryHealth(
  revision: string,
  now: Date,
  reason: string,
): RepositoryHealthProjectionV1 {
  return {
    schemaVersion: 1,
    kind: "repository_health.projection",
    observedAt: now.toISOString(),
    repositoryRevision: revision,
    measures: {
      convergence: unknownHealthMeasure(reason),
      longestStop: unknownHealthMeasure(reason),
      freshness: unknownHealthMeasure(reason),
      lervoDebt: unknownHealthMeasure(reason),
      deferred: unknownHealthMeasure(reason),
      brokenLinks: unknownHealthMeasure(reason),
      find: unknownHealthMeasure(reason),
    },
  };
}

/**
 * A resident in one of these states has stopped converging; `idle`, `running` and `busy` are
 * the activity of one that still converges and change every cycle.
 */
export function residentStateStopped(state: string | null): boolean {
  return state === "attention" || state === "waiting" || state === "stopped";
}

/** A measure read whole at `at`; unknown once it is older than `maxAge`. */
export function observedHealthMeasure<T>(
  value: T,
  at: string,
  maxAge: number,
  source: string[],
  gap: boolean,
  now: Date,
): RepositoryHealthMeasureV1<T> {
  const elapsed = now.getTime() - Date.parse(at);
  if (!Number.isFinite(elapsed) || elapsed < 0 || elapsed > maxAge)
    return unknownHealthMeasure("source_stale", source);
  return {
    value,
    observedAt: at,
    validUntil: new Date(Date.parse(at) + maxAge).toISOString(),
    source,
    coverage: "complete",
    status: gap ? "gap" : "within_target",
    reason: null,
  };
}

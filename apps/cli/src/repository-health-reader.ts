import { readRepositoryFile } from "@lervo/context";
import type { RepositoryHealthProjectionV1 } from "@lervo/application-contract";
import {
  residentStateStopped,
  unknownHealthMeasure,
  unknownRepositoryHealth,
} from "./repository-health-measure.js";
export { unknownHealthMeasure, unknownRepositoryHealth } from "./repository-health-measure.js";
import { healthRefreshCause } from "./repository-health-refresh-record.js";
import { validHealthProjection } from "./repository-health-validation.js";
import { inspectKnowledgeResidentHealth } from "@lervo/repository-knowledge-runtime";
import { expireHealthFreshness } from "./repository-health-freshness.js";

export const REPOSITORY_HEALTH_PATH = ".lervo/state/repository-health.json";
export const MAXIMUM_HEALTH_FILE_BYTES = 64 * 1024;
export const HEALTH_MAXIMUM_AGE_MS = 20 * 60_000;
export const HEALTH_MEASURES = [
  "convergence",
  "longestStop",
  "freshness",
  "lervoDebt",
  "deferred",
  "brokenLinks",
  "find",
] as const;

/** Bounded projection and live heartbeat reads; no event scan, provider, lint or repair. */
export async function readRepositoryHealth(input: {
  root: string;
  repositoryRevision: string;
  now: Date;
  /**
   * Terminal turns keep a projection made before the latest repository change, within the same
   * age window, instead of hiding every measure; the formatter labels it. Attention stays exact.
   */
  acceptEarlierRevision?: boolean;
}): Promise<RepositoryHealthProjectionV1> {
  const fallback = (reason: string) =>
    unknownRepositoryHealth(input.repositoryRevision, input.now, reason);
  try {
    const value = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(
        await readRepositoryFile(input.root, REPOSITORY_HEALTH_PATH, MAXIMUM_HEALTH_FILE_BYTES),
      ),
    ) as RepositoryHealthProjectionV1;
    if (!validHealthProjection(value)) return fallback("projection_invalid");
    const age = input.now.getTime() - Date.parse(value.observedAt);
    // ADR-1126: whatever else an old projection is refused for, its reader hears why it is old.
    const refused = async (reason: string) => ({
      ...fallback(reason),
      observedAt: value.observedAt,
      ...(age > HEALTH_MAXIMUM_AGE_MS
        ? { refresh: await healthRefreshCause(input.root, input.now) }
        : {}),
    });
    if (
      value.repositoryRevision !== input.repositoryRevision &&
      input.acceptEarlierRevision !== true
    )
      return await refused("projection_revision_changed");
    if (age < 0 || age > HEALTH_MAXIMUM_AGE_MS)
      return await refused(age < 0 ? "projection_clock_skew" : "projection_stale");
    for (const key of HEALTH_MEASURES) {
      const measure = value.measures[key];
      if (key === "freshness") {
        value.measures.freshness = expireHealthFreshness(value.measures.freshness, input.now);
        continue;
      }
      if (key === "convergence" && value.measures.convergence.value !== null) {
        const convergence = value.measures.convergence;
        // ADR-0602: liveness is the resident's presence, probed now, not its last write's age.
        const live = await inspectKnowledgeResidentHealth(input.root, input.now).catch(() => null);
        // ADR-0811: only a stop or a recovery since the projection changes the measure; idle and
        // running alternate every cycle and keep it.
        if (
          live === null ||
          live.status === "not_running" ||
          residentStateStopped(live.state) !==
            residentStateStopped(convergence.value!.residentState)
        ) {
          value.measures.convergence = unknownHealthMeasure(
            "resident_observation_stale_or_changed",
            convergence.source,
          );
          continue;
        }
        convergence.validUntil = new Date(
          Date.parse(convergence.observedAt!) + HEALTH_MAXIMUM_AGE_MS,
        ).toISOString();
      }
      if (
        measure.status !== "unknown" &&
        (Date.parse(measure.observedAt!) > input.now.getTime() ||
          Date.parse(measure.validUntil!) < input.now.getTime())
      )
        value.measures[key] = unknownHealthMeasure("source_stale", measure.source);
    }
    return value;
  } catch {
    return {
      ...fallback("projection_missing_or_unreadable"),
      refresh: await healthRefreshCause(input.root, input.now),
    };
  }
}

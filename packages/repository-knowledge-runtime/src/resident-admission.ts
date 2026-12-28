import {
  knowledgeConvergenceEventSchemaVersion,
  writerEventSchemaVersion,
} from "@lervo/event-contract";
import { EARLIER_WRITER_REFRESH_MILLISECONDS, heldRepositoryPresence } from "./held-presence.js";

import { recordKnowledgeResidentHealth } from "./resident-health.js";

/** A failed hold record retries after a second, doubling to this ceiling. */
const HOLD_RECORD_RETRY_CEILING_MILLISECONDS = 15 * 60_000;

/**
 * ADR-0470: why a resident that should run for a checkout cannot start yet. A held resident is
 * never silent: it records `attention` with this reason, and its process presence proves it holds,
 * so the doctor, attention, and status report the cause instead of an absent resident.
 * - `event_schema_outdated`: the checkout's event writer is older than the resident appends.
 * - `event_schema_newer`: the checkout selects an event schema newer than this release reads, as
 *   after an upgrade while this release still runs; a Lervo that reads it must serve the checkout.
 * - `resident_start_failed`: opening the checkout's project storage, activating its writer, or
 *   starting its resident failed for another reason, such as a damaged writer coordinate; the host
 *   status names the failure code.
 */
export type KnowledgeResidentHoldReason =
  "event_schema_outdated" | "event_schema_newer" | "resident_start_failed";

const HOLD_REASONS: ReadonlySet<string> = new Set<KnowledgeResidentHoldReason>([
  "event_schema_outdated",
  "event_schema_newer",
  "resident_start_failed",
]);

/** Pure: whether a recorded resident reason is a hold, read from heartbeats of any release. */
export function isKnowledgeResidentHoldReason(
  value: string | null | undefined,
): value is KnowledgeResidentHoldReason {
  return value !== null && value !== undefined && HOLD_REASONS.has(value);
}

/**
 * Pure: null admits the resident; a reason holds it. The ADR-0466/0469 resident appends knowledge
 * convergence events (owner lease, continuity), so it needs a writer that has reached their version.
 */
export function knowledgeResidentHoldReason(
  writableEventSchemaVersion: number | undefined,
): KnowledgeResidentHoldReason | null {
  return writerEventSchemaVersion(writableEventSchemaVersion) <
    knowledgeConvergenceEventSchemaVersion
    ? "event_schema_outdated"
    : null;
}

/**
 * Records a held resident until stopped. ADR-0602: it writes once and holds its process presence,
 * which readers probe; it proves only that a host process intends to serve the checkout and why
 * it cannot, and claims no knowledge work.
 */
export function startKnowledgeResidentHold(input: {
  repositoryRoot: string;
  workerId: string;
  reason: KnowledgeResidentHoldReason;
  onFailure: (error: unknown) => void;
  record?: (
    input: Parameters<typeof recordKnowledgeResidentHealth>[0],
  ) => Promise<{ earlierWriters: boolean } | void>;
}): () => Promise<void> {
  const record = input.record ?? recordKnowledgeResidentHealth;
  const presence = heldRepositoryPresence(input.repositoryRoot);
  let writing: Promise<void> = Promise.resolve();
  let failures = 0;
  let retry: NodeJS.Timeout | null = null;
  let stopped: Promise<void> | null = null;
  const write = (state: "attention" | "stopped") => {
    writing = writing
      .then(() => presence.token())
      .then((token) =>
        record({
          repositoryRoot: input.repositoryRoot,
          workerId: input.workerId,
          state,
          reason: state === "attention" ? input.reason : null,
          presence: token,
        }),
      )
      .then(
        (outcome) => {
          failures = 0;
          // Mixed versions only: an earlier release's writer removes rows by heartbeat age.
          if (
            outcome?.earlierWriters === true &&
            state === "attention" &&
            stopped === null &&
            retry === null
          ) {
            retry = setTimeout(() => {
              retry = null;
              if (stopped === null) void write("attention");
            }, EARLIER_WRITER_REFRESH_MILLISECONDS);
            retry.unref();
          }
        },
        (error: unknown) => {
          input.onFailure(error);
          // ADR-0602: a lost write is retried once at a growing delay, since nothing rewrites it.
          if (state === "stopped" || stopped !== null) return;
          failures = Math.min(failures + 1, 64);
          retry = setTimeout(
            () => {
              retry = null;
              if (stopped === null) void write("attention");
            },
            Math.min(HOLD_RECORD_RETRY_CEILING_MILLISECONDS, 1_000 * 2 ** (failures - 1)),
          );
          retry.unref();
        },
      );
    return writing;
  };
  void write("attention");
  return () => {
    stopped ??= (async () => {
      if (retry !== null) clearTimeout(retry);
      await write("stopped");
      await presence.release();
    })();
    return stopped;
  };
}

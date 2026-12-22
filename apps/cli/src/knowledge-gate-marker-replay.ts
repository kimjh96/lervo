// What gates left in a checkout's Git directory for the next Lervo call to record, replayed before
// that call records its own check: actions a gate let run unchecked (knowledge-failed-open-marker.ts)
// and checks a gate decided whose record the store refused (knowledge-unrecorded-check.ts). A replay
// of past actions never decides the current one (pli_9d2785db).
import type { KnowledgeStoreStorage } from "@lervo/project-storage";

import { knowledgeCheckoutDigest } from "./knowledge-action-gate.js";
import {
  failedOpenReplayKind,
  failedOpenReplayNotice,
  replayFailedOpenMarker,
} from "./knowledge-failed-open-marker.js";
import { keptChecksReplayNotice, replayUnrecordedChecks } from "./knowledge-unrecorded-check.js";

/** Each marker a replay could not finish, in replay order, with what stopped it. */
export type GateMarkerReplayFailure = {
  readonly failures: readonly {
    readonly marker: "failed_open" | "kept_checks";
    readonly error: unknown;
  }[];
};

/**
 * Replays both markers, each whatever the other did, and returns every failure, or null. A marker
 * that failed stays, so a later call replays it and tells its failure again; neither failure hides
 * the other (pli_6972bab6).
 */
export async function replayGateMarkers(
  storage: KnowledgeStoreStorage,
  executionRoot: string,
): Promise<GateMarkerReplayFailure | null> {
  const failures: GateMarkerReplayFailure["failures"][number][] = [];
  await replayFailedOpenMarker(
    storage,
    executionRoot,
    knowledgeCheckoutDigest(executionRoot),
  ).catch((error: unknown) => failures.push({ marker: "failed_open", error }));
  await replayUnrecordedChecks(storage, executionRoot).catch((error: unknown) =>
    failures.push({ marker: "kept_checks", error }),
  );
  return failures.length === 0 ? null : { failures };
}

/** What a gate or the pre-tool hook says of a failed replay, one sentence per marker. */
export function gateMarkerReplayNotice(failure: GateMarkerReplayFailure): string {
  return failure.failures
    .map(({ marker, error }) =>
      marker === "failed_open" ? failedOpenReplayNotice(error) : keptChecksReplayNotice(error),
    )
    .join(" ");
}

/**
 * The kind of a failed replay: each marker with its error's kind, never a message, which names the
 * checkout's path. The pre-tool hook tells a session each kind once (pli_376ccf8b).
 */
export function gateMarkerReplayKind(failure: GateMarkerReplayFailure): string {
  return failure.failures
    .map(({ marker, error }) => `${marker}:${failedOpenReplayKind(error)}`)
    .join(" ");
}

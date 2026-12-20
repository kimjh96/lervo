// What gates left in a checkout's Git directory for the next Lervo call to record, replayed before
// that call checks its own action: actions a gate let run unchecked (knowledge-failed-open-marker.ts)
// and checks a gate decided whose record the store refused (knowledge-unrecorded-check.ts). A replay
// of past actions never decides the current one (pli_9d2785db).
import type { KnowledgeStoreStorage } from "@lervo/project-storage";

import { knowledgeCheckoutDigest } from "./knowledge-action-gate.js";
import { failedOpenReplayNotice, replayFailedOpenMarker } from "./knowledge-failed-open-marker.js";
import { replayUnrecordedChecks, UnreadableKeptChecksError } from "./knowledge-unrecorded-check.js";

/**
 * Replays both markers, each whatever the other did, and returns the first failure, or null. A
 * marker that failed stays, so a later call replays it and tells its failure again.
 */
export async function replayGateMarkers(
  storage: KnowledgeStoreStorage,
  executionRoot: string,
): Promise<{ error: unknown } | null> {
  const failedOpen = await replayFailedOpenMarker(
    storage,
    executionRoot,
    knowledgeCheckoutDigest(executionRoot),
  ).then(
    () => null,
    (error: unknown) => ({ error }),
  );
  const unrecorded = await replayUnrecordedChecks(storage, executionRoot).then(
    () => null,
    (error: unknown) => ({ error }),
  );
  return failedOpen ?? unrecorded;
}

/** What a gate or the pre-tool hook says of a failed replay; nothing of the action at hand. */
export function gateMarkerReplayNotice(error: unknown): string {
  return error instanceof UnreadableKeptChecksError
    ? "Lervo could not record checks earlier gates kept (knowledge_kept_checks_unreadable); it set them aside in lervo/unrecorded-checks-unreadable under the checkout's Git directory."
    : failedOpenReplayNotice(error);
}

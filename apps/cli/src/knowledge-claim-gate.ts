// The claim's acknowledgement gate (ADR-0687, delivery, "Enforcement points"): `lervo assignment
// claim` checks the session's acknowledged rules before it writes the claim. A check that cannot
// finish lets the claim proceed, says so, and records the gap; it never passes silently.
import { gateMarkerReplayNotice } from "./knowledge-gate-marker-replay.js";
import {
  checkKnowledgeAction,
  recordFailedOpenCheck,
  unrecordedCheckNotice,
} from "./knowledge-gate-check.js";
import { failedOpenReplayKind } from "./knowledge-failed-open-marker.js";
import { keptCheckNotice } from "./knowledge-unrecorded-check.js";
import type { CliIo } from "./types.js";

/** What a claim says of its check that failed: the failure's name, never its message or a path. */
const claimCheckFailedNotice = (error: unknown): string =>
  `Lervo could not check this session's acknowledged owner rules (knowledge_claim_check_failed, ${failedOpenReplayKind(error)}); the claim proceeds unchecked.`;

/** What a claim says when the records that name its agent session do not read. */
const CLAIM_SESSION_UNREADABLE_NOTICE =
  "Lervo could not read the launch records that name this session's agent (knowledge_claim_session_unreadable); the claim proceeds and the unchecked claim is recorded.";

/** A claim held until its agent session acknowledges the current owner rules. */
export class KnowledgeClaimHeldError extends Error {
  readonly code = "knowledge_acknowledgement_required";
  constructor(reason: string) {
    super(reason);
    this.name = "KnowledgeClaimHeldError";
  }
}

/** Throws `KnowledgeClaimHeldError`, with the pending change as its message, when held. */
export async function assertClaimAcknowledged(
  repositoryRoot: string,
  io: Pick<CliIo, "stderr">,
  environment: NodeJS.ProcessEnv = process.env,
  now: Date = new Date(),
): Promise<void> {
  let checked;
  try {
    checked = await checkKnowledgeAction({
      workingDirectory: repositoryRoot,
      action: "claim",
      enforcementPoint: "lervo_cli",
      environment,
      now,
    });
  } catch (error) {
    io.stderr(`${claimCheckFailedNotice(error)}\n`);
    const unrecorded = await recordFailedOpenCheck(repositoryRoot, "claim", "lervo_cli", now, {
      cause: "check_failed",
    });
    if (unrecorded !== null) io.stderr(`${unrecordedCheckNotice(unrecorded)}\n`);
    return;
  }
  if (checked.replayFailure !== null)
    io.stderr(`${gateMarkerReplayNotice(checked.replayFailure)}\n`);
  if (checked.kept !== null) io.stderr(`${keptCheckNotice(checked.kept.error)}\n`);
  if (checked.outcome === "failed_open") io.stderr(`${CLAIM_SESSION_UNREADABLE_NOTICE}\n`);
  if (checked.outcome === "held") throw new KnowledgeClaimHeldError(checked.reason ?? "");
}

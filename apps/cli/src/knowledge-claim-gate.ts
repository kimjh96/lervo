// The claim's acknowledgement gate (ADR-0687, delivery, "Enforcement points"): `lervo assignment
// claim` checks the session's acknowledged rules before it writes the claim. A check that cannot
// finish refuses the claim with its code, the reason, and the next step, and records the miss (owner
// rule `rule_71ba2fb394f82b0827829cd2`): nothing is claimed unchecked. Its record's outcome is
// `failed_open`, the outcome of every check that did not finish; at this point no claim ran.
import { gateMarkerReplayNotice } from "./knowledge-gate-marker-replay.js";
import {
  checkKnowledgeAction,
  recordFailedOpenCheck,
  unrecordedCheckNotice,
} from "./knowledge-gate-check.js";
import { failedOpenReplayKind } from "./knowledge-failed-open-marker.js";
import { keptCheckNotice } from "./knowledge-unrecorded-check.js";
import type { CliIo } from "./types.js";

/** What an agent does after a claim whose check did not finish. */
const CLAIM_RETRY_STEP =
  "Nothing was claimed. Run the claim again; if it is refused again, report this code.";

/** Why a claim whose check failed is refused: the failure's name, never its message or a path. */
const claimCheckFailedReason = (error: unknown): string =>
  `Lervo could not check this session's acknowledged owner rules (${failedOpenReplayKind(error)}). ${CLAIM_RETRY_STEP}`;

/** Why a claim is refused when the records that name its agent session do not read. */
const CLAIM_SESSION_UNREADABLE_REASON = `Lervo could not read the launch records that name this session's agent. ${CLAIM_RETRY_STEP}`;

/** A claim refused because its check could not finish, so nobody knows what it would have decided. */
export class KnowledgeClaimUncheckedError extends Error {
  constructor(
    readonly code: "knowledge_claim_check_failed" | "knowledge_claim_session_unreadable",
    reason: string,
    options?: ErrorOptions,
  ) {
    super(reason, options);
    this.name = "KnowledgeClaimUncheckedError";
  }
}

/** A claim held until its agent session acknowledges the current owner rules. */
export class KnowledgeClaimHeldError extends Error {
  readonly code = "knowledge_acknowledgement_required";
  constructor(reason: string) {
    super(reason);
    this.name = "KnowledgeClaimHeldError";
  }
}

/**
 * Throws `KnowledgeClaimHeldError`, with the pending change as its message, when held, and
 * `KnowledgeClaimUncheckedError` when the check could not finish.
 */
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
    const unrecorded = await recordFailedOpenCheck(repositoryRoot, "claim", "lervo_cli", now, {
      cause: "check_failed",
    });
    if (unrecorded !== null) io.stderr(`${unrecordedCheckNotice(unrecorded)}\n`);
    throw new KnowledgeClaimUncheckedError(
      "knowledge_claim_check_failed",
      claimCheckFailedReason(error),
      { cause: error },
    );
  }
  if (checked.replayFailure !== null)
    io.stderr(`${gateMarkerReplayNotice(checked.replayFailure)}\n`);
  if (checked.kept !== null) io.stderr(`${keptCheckNotice(checked.kept.error)}\n`);
  if (checked.outcome === "failed_open")
    throw new KnowledgeClaimUncheckedError(
      "knowledge_claim_session_unreadable",
      CLAIM_SESSION_UNREADABLE_REASON,
    );
  if (checked.outcome === "held") throw new KnowledgeClaimHeldError(checked.reason ?? "");
}

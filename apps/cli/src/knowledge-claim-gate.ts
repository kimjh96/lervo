// The claim's acknowledgement gate (ADR-0687, delivery, "Enforcement points"): `lervo assignment
// claim` checks the session's acknowledged rules before it writes the claim. A check that cannot
// finish lets the claim proceed, says so, and records the gap; it never passes silently.
import { gateMarkerReplayNotice } from "./knowledge-gate-marker-replay.js";
import {
  checkKnowledgeAction,
  recordFailedOpenCheck,
  unrecordedCheckNotice,
} from "./knowledge-gate-check.js";
import { keptCheckNotice } from "./knowledge-unrecorded-check.js";
import type { CliIo } from "./types.js";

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
    io.stderr(
      `Lervo could not check this session's acknowledged owner rules (${error instanceof Error ? error.message : String(error)}); the claim proceeds unchecked.\n`,
    );
    const unrecorded = await recordFailedOpenCheck(repositoryRoot, "claim", "lervo_cli", now, {
      cause: "check_failed",
    });
    if (unrecorded !== null) io.stderr(`${unrecordedCheckNotice(unrecorded)}\n`);
    return;
  }
  if (checked.replayFailure !== null)
    io.stderr(`${gateMarkerReplayNotice(checked.replayFailure)}\n`);
  if (checked.kept !== null) io.stderr(`${keptCheckNotice(checked.kept.error)}\n`);
  if (checked.outcome === "failed_open")
    io.stderr(
      "Lervo could not read the launch records that name this session's agent; the claim proceeds and the unchecked claim is recorded.\n",
    );
  if (checked.outcome === "held") throw new KnowledgeClaimHeldError(checked.reason ?? "");
}

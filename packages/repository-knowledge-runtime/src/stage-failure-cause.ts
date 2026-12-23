// A failure that only wraps another one says nothing by its own code, so its status names the cause.
import type { ProjectStorage } from "@lervo/project-storage";
import {
  replayKnowledgeConvergence,
  type KnowledgeConvergenceReplay,
  type KnowledgeConvergenceStatus,
} from "@lervo/repository-knowledge";

import { withLintFailureStatus } from "./stage-lint-failure.js";
import { withVerificationFailureStatus } from "./verification-failure-status.js";
import { readEvidenceArtifact } from "./verification-source-changes.js";

const CODE = /^[A-Za-z][A-Za-z0-9_.-]{1,63}$/u;
const NAME = /^[A-Za-z][A-Za-z0-9]{1,63}$/u;

/** The cause a stage failure record names by identifier, or null when it names none. */
function recordedCause(
  record: Record<string, unknown> | null,
): NonNullable<KnowledgeConvergenceStatus["failureCause"]> | null {
  if (record?.kind !== "stage_failure") return null;
  const { code, name } = (record.cause ?? {}) as { code?: unknown; name?: unknown };
  const cause = {
    code: typeof code === "string" && CODE.test(code) ? code : null,
    name: typeof name === "string" && NAME.test(name) ? name : null,
  };
  return cause.code === null && cause.name === null ? null : cause;
}

/** Status of a stop whose record names a cause under its own code gains that cause (ADR-0820). */
async function withFailureCauseStatus(
  storage: Pick<ProjectStorage, "artifacts" | "events">,
  status: KnowledgeConvergenceStatus,
  replay: KnowledgeConvergenceReplay,
): Promise<KnowledgeConvergenceStatus> {
  if (status.reason === null) return status;
  const active = replay().find((row) => row.outcome === null);
  const cause = recordedCause(
    await readEvidenceArtifact(storage.artifacts, active?.latest?.payload.dependencyHash),
  );
  return cause === null ? status : { ...status, failureCause: cause };
}

/** Everything a stopped stage recorded about why it stopped: the command, the finding, or the cause. */
export async function withStopCauseStatus(
  storage: Pick<ProjectStorage, "artifacts" | "events">,
  status: KnowledgeConvergenceStatus,
  replay: KnowledgeConvergenceReplay = () => replayKnowledgeConvergence(storage.events),
): Promise<KnowledgeConvergenceStatus> {
  const verified = await withVerificationFailureStatus(storage, status, replay);
  const linted = await withLintFailureStatus(storage, verified, replay);
  return withFailureCauseStatus(storage, linted, replay);
}

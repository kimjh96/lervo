// ADR-1008: a hook failure's closed reason names the boundary that failed. Many causes share one
// reason, so the record keeps the identity of the error under it beside the reason.
import { RepositorySnapshotError } from "@lervo/orchestrator";
import type { TerminalHookFailureCause, TerminalHookFailureReason } from "@lervo/schemas";

import { TerminalHookFailure, terminalHookFailureReason } from "./terminal-hook-budget.js";
import type { TerminalLifecycleInspection } from "./terminal-hook-contract.js";
import { REPOSITORY_REPLICA_SERVICE_INSPECTION_FAILED } from "./terminal-repository-replica-service-inspection.js";
import { failureIdentity } from "./work-save-failures.js";
import { isWorkstreamProblemCode, WORKSTREAM_STATE_INVALID } from "./workstream-problem.js";

/** Why a hook failed, as its stage observation records it. */
export interface TerminalHookFailureRecord {
  failureReason: TerminalHookFailureReason;
  /** Absent when the reason is the whole failure, as for a deadline or a limit. */
  failureCause?: TerminalHookFailureCause;
}

/** The snapshot code many places share, so alone it names no cause. */
const SHARED_SNAPSHOT_CODE = "repository_snapshot_failed";

function failureCause(
  error: unknown,
  reason: TerminalHookFailureReason,
): TerminalHookFailureCause | undefined {
  // The first of several errors, as `terminalHookFailureReason` reads them.
  if (error instanceof AggregateError && error.errors.length > 0)
    return failureCause(error.errors[0], reason);
  const saysReason =
    (error instanceof TerminalHookFailure || error instanceof RepositorySnapshotError) &&
    error.code === reason;
  // Any other code, as of a snapshot that failed under a storage reason, is itself the cause.
  if (!saysReason) return failureIdentity(error);
  if (error instanceof RepositorySnapshotError && error.fault !== undefined)
    return failureIdentity(error);
  if (error.cause !== undefined) return failureCause(error.cause, reason);
  return reason === SHARED_SNAPSHOT_CODE ? { ...failureIdentity(error), code: null } : undefined;
}

export function terminalHookFailureRecord(error: unknown): TerminalHookFailureRecord {
  const failureReason = terminalHookFailureReason(error);
  const cause = failureCause(error, failureReason);
  return { failureReason, ...(cause === undefined ? {} : { failureCause: cause }) };
}

/** A `Stop` step that could not store what it had to; the `Stop` itself goes on. */
export function storageFailureRecord(error: unknown): TerminalHookFailureRecord {
  return terminalHookFailureRecord(
    new TerminalHookFailure("event_persistence_failed", { cause: error }),
  );
}

type LifecycleIssue = TerminalLifecycleInspection["issues"][number];

/**
 * Knowledge inspections own every `*_inspection_failed` code except the replica service's, which
 * is a host lifecycle check; it keeps its own issue code and degrades the turn as a lifecycle
 * failure, never as skipped knowledge checks.
 */
function lifecycleFailureReason({ code }: LifecycleIssue): TerminalHookFailureReason | null {
  if (
    code === REPOSITORY_REPLICA_SERVICE_INSPECTION_FAILED ||
    code === WORKSTREAM_STATE_INVALID ||
    isWorkstreamProblemCode(code)
  )
    return "lifecycle_inspection_failed";
  return code.endsWith("_inspection_failed") ? "knowledge_inspection_failed" : null;
}

/** The inspection a `Stop` could not finish, a knowledge one first; undefined when all finished. */
export function lifecycleFailureRecord(
  issues: readonly LifecycleIssue[],
): TerminalHookFailureRecord | undefined {
  for (const failureReason of [
    "knowledge_inspection_failed",
    "lifecycle_inspection_failed",
  ] as const) {
    const issue = issues.find((candidate) => lifecycleFailureReason(candidate) === failureReason);
    if (issue !== undefined)
      return {
        failureReason,
        failureCause: { ...(issue.cause ?? { code: null }), inspection: issue.code },
      };
  }
  return undefined;
}

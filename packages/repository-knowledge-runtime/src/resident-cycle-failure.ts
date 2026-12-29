import { residentFailureCause } from "./resident-failure-cause.js";
import type { ResidentCycleFailure } from "./resident-cycle-state.js";

export const RESIDENT_FAILURE_CODE = /^[a-z][a-z0-9_]{2,80}$/u;
const UNCLASSIFIED = "unclassified_failure";
const TYPED_FAILURES = new Set([
  "RepositoryKnowledgeError",
  "KnowledgeConvergenceRuntimeError",
  "RepositorySnapshotError",
  "HealthRefreshProcessError",
  "ResidentStepError",
]);

/**
 * ADR-0465: only Lervo-authored messages may enter owner-only local diagnostics. An error Lervo has
 * no code for tells what it was by its names alone (ADR-1114).
 */
export function residentCycleFailure(
  error: unknown,
  repositoryRoot: string,
): Pick<ResidentCycleFailure, "code" | "detail"> {
  const raw = (error as { code?: unknown } | null)?.code;
  const code = typeof raw === "string" && RESIDENT_FAILURE_CODE.test(raw) ? raw : UNCLASSIFIED;
  const message = error instanceof Error && TYPED_FAILURES.has(error.name) ? error.message : "";
  const detail = (repositoryRoot.length > 1 ? message.split(repositoryRoot).join(".") : message)
    .replace(/[\r\n\0]+/gu, " ")
    .trim()
    .slice(0, 300);
  if (detail !== "") return { code, detail };
  return { code, detail: code === UNCLASSIFIED ? residentFailureCause(error) : null };
}

import { residentFailureCause } from "./resident-failure-cause.js";
import type { ResidentCycleFailure } from "./resident-cycle-state.js";

export const RESIDENT_FAILURE_CODE = /^[a-z][a-z0-9_]{2,80}$/u;
/** The longest detail the private state keeps: its reader refuses a longer one with the whole state. */
export const RESIDENT_FAILURE_DETAIL_MAXIMUM = 300;
const UNCLASSIFIED = "unclassified_failure";
const TYPED_FAILURES = new Set([
  "RepositoryKnowledgeError",
  "KnowledgeConvergenceRuntimeError",
  "RepositorySnapshotError",
  "ResidentProcessError",
  "ResidentStepError",
  "GitReadError",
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
  const told = (repositoryRoot.length > 1 ? message.split(repositoryRoot).join(".") : message)
    .replace(/[\r\n\0]+/gu, " ")
    .trim();
  const detail = told !== "" ? told : code === UNCLASSIFIED ? residentFailureCause(error) : null;
  return { code, detail: detail?.slice(0, RESIDENT_FAILURE_DETAIL_MAXIMUM) ?? null };
}

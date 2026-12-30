import {
  residentCycleFailure,
  type ResidentFailureSubject,
} from "@lervo/repository-knowledge-runtime";

import {
  residentLogConditionsText,
  type ResidentLogConditions,
} from "./resident-log-conditions.js";
import { stampedTextLine, type ResidentLogStamp } from "./resident-log-stamp.js";

/** What a host or its command does for the residents, beside each resident's own steps. */
export type HostResidentFailureSubject =
  ResidentFailureSubject | "health_refresh_record" | "resident_start" | "host_scan";

const SUBJECT_TEXT: Record<HostResidentFailureSubject, string> = {
  convergence: "Knowledge convergence failed",
  health_refresh: "Repository health refresh failed",
  health_refresh_record: "Record of the repository health refresh failed",
  resident_state: "Record of the resident's state failed",
  continuity: "Convergence continuity failed",
  ownership: "Check of the convergence owner failed",
  repository_hold: "Reading of the repository hold failed",
  local_base: "Update of the local base branch failed",
  schedule: "Schedule of the resident failed",
  retention: "Evidence retention failed",
  ci_runs: "Reading of the CI runs failed",
  memory_canon: "Check of agents' memory against owner rules failed",
  decision_comparison: "Comparison of decision records failed",
  memory_ground: "Check of memory whose ground moved failed",
  resident_start: "Start of the resident failed",
  host_scan: "Host knowledge resident scan failed",
};

/**
 * One bounded line per failed step of a resident for the owner-only worker log. The code stays the
 * stable classifier. A typed Lervo failure adds its message, so a concurrent edit or unsafe
 * source names the path that caused it; an error Lervo has no code for adds its names, never its
 * message (ADR-1114). The stamp
 * leads the line, so a shared log shows which process failed and when. The conditions end it, so a
 * time limit shows the load and the cycles it ran beside.
 */
export function knowledgeWorkerFailureLine(
  error: unknown,
  repositoryRoot: string,
  stamp: ResidentLogStamp,
  conditions: ResidentLogConditions,
  failed: HostResidentFailureSubject,
): string {
  const { code, detail } = residentCycleFailure(error, repositoryRoot);
  // A host resident serves many checkouts from one log, so every line names its checkout.
  const subject =
    repositoryRoot.length > 0
      ? `${SUBJECT_TEXT[failed]} in ${repositoryRoot.replace(/[\r\n\0]+/gu, " ")}`
      : SUBJECT_TEXT[failed];
  return stampedTextLine(
    stamp,
    `${subject}: ${code}${detail ? ` (${detail})` : ""} ${residentLogConditionsText(conditions)}\n`,
  );
}

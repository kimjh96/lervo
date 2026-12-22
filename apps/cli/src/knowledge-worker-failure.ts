import {
  residentCycleFailure,
  type ResidentFailureSubject,
} from "@lervo/repository-knowledge-runtime";

import {
  residentLogConditionsText,
  type ResidentLogConditions,
} from "./resident-log-conditions.js";
import { stampedTextLine, type ResidentLogStamp } from "./resident-log-stamp.js";

const SUBJECT_TEXT: Record<ResidentFailureSubject, string> = {
  convergence: "Knowledge convergence failed",
  health_refresh: "Repository health refresh failed",
};

/**
 * One bounded line per failed resident cycle or health refresh for the owner-only worker log. The code stays the
 * stable classifier. A typed Lervo failure adds its message, so a concurrent edit or unsafe
 * source names the path that caused it; native and provider errors stay code-only. The stamp
 * leads the line, so a shared log shows which process failed and when. The conditions end it, so a
 * time limit shows the load and the cycles it ran beside.
 */
export function knowledgeWorkerFailureLine(
  error: unknown,
  repositoryRoot: string,
  stamp: ResidentLogStamp,
  conditions: ResidentLogConditions,
  failed: ResidentFailureSubject = "convergence",
): string {
  const { code, detail } = residentCycleFailure(error, repositoryRoot);
  // A host resident serves many checkouts from one log, so every line names its checkout.
  const subject =
    repositoryRoot.length > 0
      ? `${SUBJECT_TEXT[failed]} in ${repositoryRoot.replace(/[\r\n\0]+/gu, " ")}`
      : "Host knowledge resident scan failed";
  return stampedTextLine(
    stamp,
    `${subject}: ${code}${detail ? ` (${detail})` : ""} ${residentLogConditionsText(conditions)}\n`,
  );
}

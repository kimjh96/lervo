// ADR-0846: how `lervo work done` says the checks of the worker's role. Each status is counted,
// a check that failed or is not known names what it was judged on, and a passed one counts it.
import type { RoleCheckJudgment, RoleCheckStatus } from "@lervo/roles";

import type { WorkRoleChecks } from "./work-role-checks.js";

/** At most this many pieces of evidence are listed under one check; the rest are counted. */
const LISTED_EVIDENCE = 5;
const STATUSES: readonly RoleCheckStatus[] = ["passed", "failed", "unknown"];

export function workRoleChecksText(report: WorkRoleChecks): string {
  const at = report.commit === null ? "with no commit" : `at ${report.commit.slice(0, 12)}`;
  if (report.unread !== null) {
    const detail = report.unread.detail === null ? "" : ` (${report.unread.detail})`;
    return `The checks of ${report.agentId}'s role ${at} are unknown: ${report.unread.reason}${detail}.\n`;
  }
  const counts = STATUSES.map(
    (status) => `${report.checks.filter((check) => check.status === status).length} ${status}`,
  ).join(", ");
  const head = `Role checks of ${report.roleId} for ${report.agentId} ${at}: ${counts}.\n`;
  return head + report.checks.map(checkText).join("");
}

function checkText(check: RoleCheckJudgment): string {
  const detail = check.detail === undefined ? "" : ` (${check.detail})`;
  const line = `  ${check.status} ${check.checkId} (${check.category}): ${check.reason}${detail}`;
  if (check.status === "passed") return `${line}, ${check.evidence.length} evidence\n`;
  const listed = check.evidence.slice(0, LISTED_EVIDENCE);
  const more = check.evidence.length - listed.length;
  return [
    `${line}\n`,
    ...listed.map((item) => `    ${item.said} ${item.ref}\n`),
    ...(more > 0 ? [`    and ${more} more\n`] : []),
  ].join("");
}

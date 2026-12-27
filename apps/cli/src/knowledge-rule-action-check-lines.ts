// ADR-0855 section 6: the day report's lines for consequential actions per agent. A report written
// before Lervo counted them says so, and a store that could not be read names its code; neither is
// shown as a day without actions. A miss does not say whether the action ran: a commit, push, or merge
// did, and a refused assignment claim did not.
import type { OwnerRuleDayReport } from "@lervo/repository-knowledge-runtime";

type Section = NonNullable<OwnerRuleDayReport["actionChecks"]>;
type Row = Extract<Section, { status: "read" }>["agents"][number];

const HEADING = "Consequential actions (ADR-0855)";

function rowLine(row: Row): string {
  const parts = [
    `${row.actions} actions`,
    `${row.decidedInTime} decided in time`,
    `${row.missed} not decided in time`,
  ];
  const causes = Object.entries(row.causes)
    .sort(([left], [right]) => (left < right ? -1 : 1))
    .map(([cause, count]) => `${cause} ${count}`);
  if (causes.length > 0) parts.push(`by cause: ${causes.join(", ")}`);
  if (row.missed > 0)
    parts.push(
      `finished late: allowed ${row.late.allowed}, held ${row.late.held}, session unreadable ${row.late.unidentified}`,
      `never finished ${row.neverFinished}`,
    );
  if (row.decidedAndFailedOpen > 0)
    parts.push(`decided and failed_open at one point ${row.decidedAndFailedOpen}`);
  return `  ${row.agentId ?? "no agent known"} · ${parts.join(" · ")}`;
}

/** The report's action check lines. */
export function actionCheckLines(section: OwnerRuleDayReport["actionChecks"]): string[] {
  if (section === undefined) return [`${HEADING}: not recorded when this report was written.`];
  if (section.status === "unreadable")
    return [`${HEADING} could not be read from the knowledge store: ${section.reason}.`];
  const scanned =
    section.throughSeq === null
      ? `no record after event ${section.afterSeq}`
      : `events ${section.afterSeq + 1} to ${section.throughSeq}`;
  if (section.agents.length === 0) return [`${HEADING}: none checked on the day (${scanned}).`];
  return [`${HEADING}, by agent (${scanned}):`, ...section.agents.map(rowLine)];
}

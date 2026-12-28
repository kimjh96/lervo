// ADR-0855 section 6: the day report's lines for consequential actions per agent. A report written
// before Lervo counted them says so, and a store that could not be read names its code; neither is
// shown as a day without actions. A miss does not say whether the action ran: a refused assignment
// claim did not, nor did an AI session's commit, push, or merge whose check can never finish
// (ADR-0855, sections 7 and 8); the others did.
import type { OwnerRuleDayReport } from "@lervo/repository-knowledge-runtime";

type Section = NonNullable<OwnerRuleDayReport["actionChecks"]>;
type Row = Extract<Section, { status: "read" }>["agents"][number];

const HEADING = "Consequential actions (ADR-0855)";

/** The words of one agent's line. */
const ROW_WORDS = {
  noAgent: "no agent known",
  actions: "actions",
  decidedInTime: "decided in time",
  missed: "not decided in time",
  causes: "by cause",
  late: "finished late",
  lateOutcomes: { allowed: "allowed", held: "held", unidentified: "session unreadable" },
  neverFinished: "never finished",
  decidedAndFailedOpen: "decided and failed_open at one point",
} as const;

function rowLine(row: Row): string {
  const words = ROW_WORDS;
  const parts = [
    `${row.actions} ${words.actions}`,
    `${row.decidedInTime} ${words.decidedInTime}`,
    `${row.missed} ${words.missed}`,
  ];
  const causes = Object.entries(row.causes)
    .sort(([left], [right]) => (left < right ? -1 : 1))
    .map(([cause, count]) => `${cause} ${count}`);
  if (causes.length > 0) parts.push(`${words.causes}: ${causes.join(", ")}`);
  if (row.missed > 0) {
    const late = (["allowed", "held", "unidentified"] as const).map(
      (outcome) => `${words.lateOutcomes[outcome]} ${row.late[outcome]}`,
    );
    parts.push(`${words.late}: ${late.join(", ")}`, `${words.neverFinished} ${row.neverFinished}`);
  }
  if (row.decidedAndFailedOpen > 0)
    parts.push(`${words.decidedAndFailedOpen} ${row.decidedAndFailedOpen}`);
  return `  ${row.agentId ?? words.noAgent} · ${parts.join(" · ")}`;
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

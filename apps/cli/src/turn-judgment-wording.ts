// The words the turn-judgment reports show people: `lervo knowledge rules violations` and the
// operating-attention items made from the same record. A failure starts with its code.
import type { UncheckedLaterWordsV1 } from "@lervo/application-contract";

const NO_AGENT = "no agent";

/** How a report names the agent of a turn, also when the turn's session is no agent's. */
export function turnAgentName(agentId: string | null): string {
  return agentId ?? NO_AGENT;
}

export const RULE_VIOLATIONS_TEXT = {
  rulesUnreadable:
    "rules_unreadable: The rules could not be read, so no violation is shown as counted only; a language break may show as awaiting a hold that never comes.",
  perRule: "Per rule (kept · violated · cleared · not judgeable · unchecked):",
  noViolations: "No confirmed violations.",
  violations: "Confirmed violations:",
  laterWordsUnchecked: "Written after another check held the turn, and not judged:",
  deliveriesUnreadable:
    "rule_deliveries_unreadable: Rule deliveries could not be read, so how each rule reached its session is unknown.",
  deliveries: "Rule deliveries (ADR-0853):",
} as const;

/** What turns another check held wrote after it, when no judgment read those words (ADR-1016). */
export function laterWordsSentence(
  turns: readonly UncheckedLaterWordsV1[],
  maximumNamed: number,
): string {
  if (turns.length === 0) return "";
  const named = turns
    .slice(0, maximumNamed)
    .map((turn) => `${turnAgentName(turn.agentId)} at ${turn.at}: ${turn.reason}`)
    .join("; ");
  const older = turns.length > maximumNamed ? "; and older ones" : "";
  const [subject, held] = turns.length === 1 ? ["turn", "it"] : ["turns", "them"];
  return ` ${turns.length} ${subject} wrote on after another check held ${held}, and no judgment reached those words (${named}${older}); whether they kept the rules is unknown.`;
}

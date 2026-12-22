// ADR-0853: the lines that say what rule deliveries carried, for the day report and for `lervo
// knowledge rules violations`. A report written before Lervo counted them says so, and a store that
// could not be read names its code; neither is shown as a day without deliveries.
import {
  RULE_DELIVERY_CALLS,
  type OwnerRuleDayReport,
  type RuleDeliveryCall,
  type RuleDeliveryCounts,
} from "@lervo/repository-knowledge-runtime";

type Section = NonNullable<OwnerRuleDayReport["ruleDeliveries"]>;
type Row = Extract<Section, { status: "read" }>["agents"][number];

const HEADING = "Rule reach (ADR-0853)";
const CALL_TEXT: Record<RuleDeliveryCall, string> = {
  action: "actions",
  write: "writes",
  possible_write: "commands that may write (outside what the call is known to do)",
  read: "reads",
  unknown: "calls of unknown kind",
};

/** One line per kind of call that had a delivery, each with its denominator. */
export function ruleDeliveryCountLines(counts: RuleDeliveryCounts): string[] {
  const total = RULE_DELIVERY_CALLS.reduce((sum, call) => sum + counts[call].deliveries, 0);
  return RULE_DELIVERY_CALLS.filter((call) => counts[call].deliveries > 0).map((call) => {
    const { deliveries, withRules, denied, wholeRules } = counts[call];
    return `${deliveries} of ${total} recorded tool call deliveries at ${CALL_TEXT[call]}: ${withRules} selected rules, ${wholeRules} rules arrived whole, ${denied} refused the call`;
  });
}

function rowLines(row: Row): string[] {
  return [
    `  ${row.agentId ?? "no agent known"} · ${row.writingTurns} turns wrote or may have written, ${row.writtenPaths} paths known written · ${row.heldTurns} held every rule in full before · ${row.missingTurns} missed one · ${row.unprovenTurns} not proven`,
    ...ruleDeliveryCountLines(row.deliveries).map((line) => `    ${line}`),
  ];
}

/** The day report's reach lines. */
export function ruleDeliveryLines(section: OwnerRuleDayReport["ruleDeliveries"]): string[] {
  if (section === undefined) return [`${HEADING}: not recorded when this report was written.`];
  if (section.status === "unreadable")
    return [`${HEADING} could not be read from the knowledge store: ${section.reason}.`];
  if (section.agents.length === 0) return [`${HEADING}: no delivery or turn recorded on the day.`];
  return [`${HEADING}, by agent:`, ...section.agents.flatMap(rowLines)];
}

// ADR-0875: the day report's lines for what the judgments of agents' words cost. A call or session
// whose tokens nothing recorded is named as unknown, and a part that could not be read is named
// with its code; neither is shown as a day that cost nothing.
import type { OwnerRuleDayReport } from "@lervo/repository-knowledge-runtime";

type Section = NonNullable<OwnerRuleDayReport["judgmentCost"]>;
type Agent = Section["agents"][number];
type Calls = NonNullable<Agent["calls"]>;
type Count = Calls["withoutTurn"];

const HEADING = "Judgment calls and tokens (ADR-0875)";
const SOURCES = [
  ["line_check", "line checks"],
  ["turn_end", "turn ends"],
  ["turn_after_hold", "after a hold"],
  ["written_check", "commits' written text"],
  ["promise_check", "promises asked again"],
] as const;

const tokens = (count: Count["tokens"]) =>
  `input ${count.inputTokens} (cached ${count.cachedInputTokens}), output ${count.outputTokens}`;

/** Calls with their known tokens; a count with no known tokens names none. */
function counted(count: Count): string {
  if (count.calls === 0) return "0 calls";
  if (count.unknown === count.calls) return `${count.calls} calls, tokens unknown`;
  const unknown = count.unknown === 0 ? "" : `, tokens of ${count.unknown} unknown`;
  return `${count.calls} calls, ${tokens(count.tokens)}${unknown}`;
}

function callParts(calls: Calls): string[] {
  const parts = SOURCES.flatMap(([source, name]) => {
    const count = calls.bySource[source];
    return count === undefined ? [] : [`${name} ${counted(count)}`];
  });
  if (parts.length === 0) parts.push("no call recorded");
  if (calls.withoutTurn.calls > 0)
    parts.push(`in no recorded turn ${calls.withoutTurn.calls} calls`);
  return parts;
}

function usagePart(usage: Agent["usage"]): string {
  if (usage === null) return "all tokens unknown";
  const without =
    usage.sessionsWithoutUsage === 0 ? "" : `, ${usage.sessionsWithoutUsage} sessions unknown`;
  const partial = usage.partial === 0 ? "" : `, ${usage.partial} records partial`;
  if (usage.sessions === 0) return `all tokens unknown${without}`;
  return `all tokens ${tokens(usage.tokens)} in ${usage.sessions} sessions${without}${partial}`;
}

function agentLines(agent: Agent): string[] {
  const parts = agent.calls === null ? ["calls unknown"] : callParts(agent.calls);
  if (agent.turnsWithoutRecordedCall > 0)
    parts.push(`turns whose calls are unknown ${agent.turnsWithoutRecordedCall}`);
  parts.push(usagePart(agent.usage));
  return [
    `  ${agent.agentId ?? "no agent known"} · ${parts.join(" · ")}`,
    ...(agent.calls?.turns ?? []).map((turn) => `    turn ended ${turn.at} · ${counted(turn)}`),
  ];
}

/** The report's judgment cost lines. */
export function judgmentCostLines(section: OwnerRuleDayReport["judgmentCost"]): string[] {
  if (section === undefined) return [`${HEADING}: not recorded when this report was written.`];
  const lines = [`${HEADING}, by agent:`];
  if (section.calls.status === "absent") lines.push("  No call was recorded on the day.");
  else if (section.calls.status === "unreadable")
    lines.push(`  The recorded calls could not be read: ${section.calls.reason}.`);
  else if (section.calls.skipped > 0)
    lines.push(`  ${section.calls.skipped} lines of the recorded calls did not read.`);
  if (section.usage.status === "unreadable")
    lines.push(`  The sessions' usage records could not be read: ${section.usage.reason}.`);
  return [...lines, ...section.agents.flatMap(agentLines)];
}

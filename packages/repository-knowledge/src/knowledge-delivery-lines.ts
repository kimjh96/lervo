import type { KnowledgeRuleProfile } from "./knowledge-rule-profile.js";

// The lines a knowledge delivery puts around the rules it carries: what it names, counts, and
// defers, worded for the agent that reads them (delivery, "What is delivered").

const showCommand = (ruleId: string) => `\`lervo knowledge rules show ${ruleId}\``;

export function titleLine(rule: KnowledgeRuleProfile): string {
  const state =
    rule.state === "dormant" ? `dormant, ${rule.dormantBecause ?? "scope_unmatched"}` : rule.weight;
  return `- ${rule.title} (${state}) · ${showCommand(rule.ruleId)}`;
}

/** The line for rules left out for space, and how many of them, from the first, it names by ID. */
export function omittedLine(
  ruleIds: readonly string[],
  room: number,
): { text: string; named: number } {
  if (ruleIds.length === 0) return { text: "", named: 0 };
  const head =
    "Also applies, not shown for space; read each with `lervo knowledge rules show <rule-id>`: ";
  let listed = ruleIds.length;
  for (; listed > 0; listed -= 1) {
    const rest = ruleIds.length - listed;
    const line = `${head}${ruleIds.slice(0, listed).join(", ")}${rest > 0 ? `, +${rest} more` : ""}.`;
    if (line.length <= room) return { text: line, named: listed };
  }
  return { text: `${head}+${ruleIds.length} more (\`lervo knowledge rules\`).`, named: 0 };
}

/** Says how many more rules the call selects, without naming them in place of their text. */
export function actionDeferredLine(count: number): string {
  const rules = count === 1 ? "rule this call selects comes" : "rules this call selects come";
  return `${count} more owner ${rules} in full when you repeat it; the call runs once you hold them all.`;
}

export function deferredLine(count: number): string {
  const rules =
    count === 1
      ? "rule that applies to every action comes"
      : "rules that apply to every action come";
  return `${count} more owner ${rules} in full with the next answer; read all now with \`lervo knowledge rules\`.`;
}

/** Names the rules for every action that no hook answer can carry whole (ADR-0719). */
export function repositoryRuleTooLongLine(ruleIds: readonly string[]): string {
  if (ruleIds.length === 0) return "";
  return `Owner rules that apply to every action but are too long for one hook answer; read each in full now with \`lervo knowledge rules show <rule-id>\`: ${ruleIds.join(", ")}.`;
}

export function sessionCountLine(remaining: number): string {
  return `${remaining} more owner rule${remaining === 1 ? "" : "s"} reach you before the reads and actions they cover. Read any now with \`lervo knowledge rules show <rule-id>\` (all: \`lervo knowledge rules\`) and learned skills with \`lervo knowledge skills show <name>\`.`;
}

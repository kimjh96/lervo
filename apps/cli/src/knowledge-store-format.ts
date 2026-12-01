import type {
  KnowledgeRuleListing,
  KnowledgeSkillEntry,
} from "@lervo/repository-knowledge-runtime";
import type { KnowledgeUseCount, KnowledgeUseMeasurement } from "@lervo/repository-knowledge";

/** Shown wherever a migrated store has no owner rule yet (ADR-0687, "A fresh host"). */
export const EMPTY_KNOWLEDGE_STORE_NOTICE =
  "This host has no Lervo knowledge yet. Connect it to a Hub or import the store from another host.";

function versionLine(listing: KnowledgeRuleListing): string {
  return listing.authority === "repository"
    ? "Lervo knowledge: this repository still holds its owner rules (not migrated to the store)."
    : `Lervo knowledge v${listing.version} (${listing.manifestDigest}); rule set ${listing.ruleSetDigest}.`;
}

export function formatKnowledgeRules(listing: KnowledgeRuleListing): string {
  const lines = [versionLine(listing)];
  if (
    listing.authority === "store" &&
    listing.rules.length === 0 &&
    listing.unreadable.length === 0
  )
    lines.push(EMPTY_KNOWLEDGE_STORE_NOTICE);
  for (const rule of listing.rules)
    lines.push(
      `  ${rule.ruleId}  ${rule.title}${rule.pendingOwnerChoice ? "  (being replaced by a later owner statement)" : ""}`,
    );
  if (listing.unreadable.length > 0)
    lines.push(`Unreadable, not shown: ${listing.unreadable.join(", ")}`);
  if (listing.rules.length > 0)
    lines.push("Read one in full with `lervo knowledge rules show <rule-id>`.");
  return `${lines.join("\n")}\n`;
}

export function formatKnowledgeRule(rule: { text: string; pending: string[] }): string {
  if (rule.pending.length === 0) return rule.text.endsWith("\n") ? rule.text : `${rule.text}\n`;
  const pending = rule.pending.map(
    (text, index) => `--- Pending owner choice ${index + 1}, not in effect ---\n${text.trimEnd()}`,
  );
  return `--- In effect ---\n${rule.text.trimEnd()}\n${pending.join("\n")}\n`;
}

export function formatKnowledgeSkills(input: {
  authority: "repository" | "store";
  skills: KnowledgeSkillEntry[];
}): string {
  if (input.authority === "repository")
    return "Learned skills are still files in this repository (not migrated to the store).\n";
  if (input.skills.length === 0) return "The store has no learned skill.\n";
  return `${[
    ...input.skills.map((skill) => `  ${skill.name}  ${skill.description}`),
    "Read one in full with `lervo knowledge skills show <name>`.",
  ].join("\n")}\n`;
}

function share(count: KnowledgeUseCount): string {
  return count.usedShare === null
    ? "nothing loaded"
    : `${count.used}/${count.loaded} sessions (${Math.round(count.usedShare * 100)}%)`;
}

/**
 * The used share per repository, adapter, and rule. `used` counts only rules an acknowledgement
 * named, so a low share means selection, or naming, needs work, never that a rule was ignored.
 */
export function formatKnowledgeUse(use: KnowledgeUseMeasurement): string {
  const lines = [
    `Owner rules used, of sessions that loaded them: ${share(use.repository)}.`,
    "Used counts only rules an acknowledgement named (`lervo knowledge ack --applied <rule-id>`).",
  ];
  for (const [adapter, count] of Object.entries(use.byAdapter))
    lines.push(`  ${adapter}: ${share(count)}`);
  for (const [ruleId, count] of Object.entries(use.byRule))
    lines.push(`${ruleId}: ${share(count)}`);
  const named = Object.entries(use.namedWithoutDelivery);
  if (named.length > 0)
    lines.push(
      `Named without a delivery in that session: ${named.map(([ruleId, sessions]) => `${ruleId} (${sessions})`).join(", ")}.`,
    );
  return `${lines.join("\n")}\n`;
}

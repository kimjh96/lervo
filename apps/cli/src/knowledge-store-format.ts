import type {
  KnowledgeRuleListing,
  KnowledgeSkillEntry,
} from "@lervo/repository-knowledge-runtime";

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
      `  ${rule.ruleId}  ${rule.title}${rule.pendingOwnerChoice ? "  (another owner text is pending your choice)" : ""}`,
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

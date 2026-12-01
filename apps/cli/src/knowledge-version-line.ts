import type { DeliverableKnowledgeRules } from "@lervo/repository-knowledge-runtime";

/** The line every delivery starts with (delivery, "What is delivered"). */
export function knowledgeVersionLine(
  rules: Pick<DeliverableKnowledgeRules, "authority" | "version" | "ruleSetDigest">,
): string {
  const line = `Lervo knowledge v${rules.version} (${rules.ruleSetDigest})`;
  return rules.authority === "store"
    ? `${line}.`
    : `${line}; owner rules come from this repository's rule files until it moves to the store.`;
}

import { KNOWLEDGE_STORE_EMPTY_HOST_NOTICE } from "@lervo/repository-knowledge";
import type { DeliverableKnowledgeRules } from "@lervo/repository-knowledge-runtime";

/**
 * The line every delivery starts with (delivery, "What is delivered"). A host with no knowledge
 * yet says so (ADR-0687, "A fresh host").
 */
export function knowledgeVersionLine(
  rules: Pick<DeliverableKnowledgeRules, "authority" | "version" | "ruleSetDigest" | "emptyHost">,
): string {
  const line = `Lervo knowledge v${rules.version} (${rules.ruleSetDigest})`;
  if (rules.emptyHost) return `${line}. ${KNOWLEDGE_STORE_EMPTY_HOST_NOTICE}`;
  return rules.authority === "store"
    ? `${line}.`
    : `${line}; owner rules come from this repository's rule files until it moves to the store.`;
}

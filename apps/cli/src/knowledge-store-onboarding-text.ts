// What `lervo init` prints about where the project's knowledge is.
import {
  KNOWLEDGE_POLICY_NOT_NAMED,
  type KnowledgeStoreOnboarding,
} from "./knowledge-store-onboarding.js";

export function knowledgeStoreText({ status, code }: KnowledgeStoreOnboarding): string {
  if (status === "waiting")
    return `knowledge: not in this host's Lervo store yet (${code}), so no owner rule is kept here; lervo upgrade --apply tries again\n`;
  const next =
    code === KNOWLEDGE_POLICY_NOT_NAMED
      ? "; .lervo/knowledge/policy.yaml could not be written and does not say so yet, and lervo init tries again"
      : "";
  return `knowledge: in this host's Lervo store (${code})${next}\n`;
}

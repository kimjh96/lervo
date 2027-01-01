import type { RepositoryKnowledgePolicy } from "./types.js";
import { knowledgeStoreViewOf } from "./knowledge-store-view-location.js";

/**
 * Whether the Lervo store holds the owner rules of the repository at `root`, which decides what
 * the route block of its `AGENTS.md` says. A knowledge view works under `repository` authority
 * (ADR-0687), but only a checkout whose knowledge is in the store has one, and what is written
 * there is proposed to that checkout (ADR-1213).
 */
export async function ownerRulesInStore(
  root: string,
  policy: Pick<RepositoryKnowledgePolicy, "knowledge">,
): Promise<boolean> {
  return policy.knowledge?.authority === "store" || (await knowledgeStoreViewOf(root)) !== null;
}

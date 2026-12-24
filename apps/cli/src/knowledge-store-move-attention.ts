// ADR-0708 "A repository that has not moved": Lervo commits none of its own knowledge work there,
// so convergence, freshness, and back links wait. This names that wait and the one step that ends
// it, so a repository whose upkeep stopped is never silent about it.
import type { KnowledgeConvergenceContinuityAttentionItemV1 } from "@lervo/application-contract";
import { loadRepositoryKnowledgeAuthority } from "@lervo/repository-knowledge";
import {
  KNOWLEDGE_STORE_MIGRATION_PENDING,
  loadConvergenceDelegation,
} from "@lervo/repository-knowledge-runtime";

import { storeRecordedAuthority } from "./knowledge-host-authority.js";

/** Shows the move's plan and what still holds it back; `--apply` runs it. */
const MOVE_PLAN_COMMAND = "lervo upgrade --knowledge-store";
const MOVE_COMMAND = "lervo upgrade --apply --knowledge-store";

/**
 * Whether background knowledge work waits for this repository's move: it delegated that work, and
 * neither its store nor its policy says the knowledge moved. A policy that says `store` over a
 * store that recorded no move is an empty host, which `knowledge_store_empty_host` reports.
 */
export async function knowledgeStoreMovePending(root: string): Promise<boolean> {
  if ((await loadConvergenceDelegation(root)) === null) return false;
  return (
    (await storeRecordedAuthority(root)) === "repository" &&
    (await loadRepositoryKnowledgeAuthority(root)) === "repository"
  );
}

export function knowledgeStoreMoveAttentionItem(): KnowledgeConvergenceContinuityAttentionItemV1 {
  return {
    schemaVersion: 1,
    kind: "knowledge_convergence_continuity",
    itemId: `knowledge_convergence_continuity_${KNOWLEDGE_STORE_MIGRATION_PENDING}`,
    state: "lervo_debt",
    findingCode: KNOWLEDGE_STORE_MIGRATION_PENDING,
    severity: "lervo_debt",
    detail: null,
    // The authority is read now; when the wait began is recorded nowhere.
    observedAt: null,
    actionOwner: "agent",
    requiresUserAction: false,
    blocking: false,
    instruction: `Lervo debt: this repository's knowledge has not moved to the Lervo store, so Lervo updates none of its documents: canonicalization, normalization, freshness, and back links wait. Nothing is lost; they run after the move. An agent moves it with ${MOVE_COMMAND}.`,
  };
}

export function isKnowledgeStoreMoveItem(
  item: KnowledgeConvergenceContinuityAttentionItemV1,
): boolean {
  return item.findingCode === KNOWLEDGE_STORE_MIGRATION_PENDING;
}

/** The one step that ends the wait: an agent moves the repository's knowledge to the store. */
export function knowledgeStoreMoveStep(): {
  actor: string;
  waitingSince: string | null;
  recommendation: string;
  inspectCommand: string;
} {
  return {
    actor: "agent",
    waitingSince: null,
    recommendation: `Move this repository's knowledge to the Lervo store with ${MOVE_COMMAND}; its canonicalization, normalization, freshness, and back links wait until then, and nothing is lost`,
    inspectCommand: MOVE_PLAN_COMMAND,
  };
}

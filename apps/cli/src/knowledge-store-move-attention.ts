// ADR-0708 "A repository that has not moved": Lervo keeps no owner rule and commits none of its own
// knowledge work there. Lervo moves such a repository by itself (ADR-0935); this names one it could
// not move yet and the step that ends the wait, so its missing rules and upkeep are never silent.
import type { KnowledgeConvergenceContinuityAttentionItemV1 } from "@lervo/application-contract";
import {
  loadRepositoryKnowledgeAuthority,
  RepositoryKnowledgeError,
} from "@lervo/repository-knowledge";
import { KNOWLEDGE_STORE_MIGRATION_PENDING } from "@lervo/repository-knowledge-runtime";

import { storeRecordedAuthority, storeRecordsMove } from "./knowledge-host-authority.js";
import { KNOWLEDGE_CLEANUP_COMMAND } from "./knowledge-store-host-move-stage.js";

/** Shows what still holds the move back; `--apply` runs it. */
const MOVE_PLAN_COMMAND = "lervo upgrade";
const MOVE_COMMAND = "lervo upgrade --apply";

/**
 * Whether owner rules and background knowledge work wait for this repository's move: its store does
 * not hold the authority. A policy that says `store` changes that only over a store that recorded no
 * move, an empty host, which `knowledge_store_empty_host` reports; over a restored one the policy is
 * out of date, and the knowledge still waits. A policy that does not read names no store, so the
 * knowledge waits there too; a store that does not read throws.
 */
export async function knowledgeStoreMovePending(root: string): Promise<boolean> {
  if ((await storeRecordedAuthority(root)) === "store") return false;
  if (await storeRecordsMove(root)) return true;
  const policy = await loadRepositoryKnowledgeAuthority(root).catch((error: unknown) => {
    if (error instanceof RepositoryKnowledgeError) return "unreadable" as const;
    throw error;
  });
  return policy !== "store";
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
    instruction: `Lervo debt: this repository's knowledge has not moved to the Lervo store, so Lervo delivers no owner rules and updates none of its documents here. Nothing is lost; both start after the move. ${MOVE_COMMAND} moves it without changing a repository file, or names what holds it. If its knowledge was restored from the store before, only ${KNOWLEDGE_CLEANUP_COMMAND} moves it again.`,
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
    recommendation: `Move this repository's knowledge to the Lervo store with ${MOVE_COMMAND}, which changes no repository file; owner rules and document upkeep wait until then, and nothing is lost`,
    inspectCommand: MOVE_PLAN_COMMAND,
  };
}

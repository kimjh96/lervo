import type { KnowledgeProposalPendingAttentionItemV1 } from "@lervo/application-contract";
import type { PendingKnowledgeProposals } from "@lervo/repository-knowledge-runtime";

/**
 * ADR-0687: stored proposals no document holds yet, as one Lervo debt item with its count and
 * oldest age. No commit gate offers them yet, so the item says what waits instead of letting a
 * current convergence state hide it.
 */
export function knowledgeProposalAttentionItems(
  pending: PendingKnowledgeProposals | null | undefined,
): KnowledgeProposalPendingAttentionItemV1[] {
  if (pending === null || pending === undefined) return [];
  return [
    {
      schemaVersion: 1,
      kind: "knowledge_proposal_pending",
      itemId: "knowledge_proposal_pending",
      state: "lervo_debt",
      reasonCode: "knowledge_proposal_offer_pending",
      count: pending.count,
      byKind: pending.byKind,
      since: pending.oldestSince,
      actionOwner: "agent",
      requiresUserAction: false,
      blocking: false,
      instruction: `Lervo debt: ${pending.count} stored document proposal${pending.count === 1 ? "" : "s"} (oldest since ${pending.oldestSince}) wait for a pull request that touches their documents; no commit gate offers them yet, and nothing waits for the owner.`,
    },
  ];
}

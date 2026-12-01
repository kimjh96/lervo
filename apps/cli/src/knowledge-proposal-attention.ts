import type { KnowledgeProposalPendingAttentionItemV1 } from "@lervo/application-contract";
import type { PendingKnowledgeProposals } from "@lervo/repository-knowledge-runtime";

/**
 * ADR-0687: stored proposals no document holds yet, as one Lervo debt item with its count and
 * oldest age. The commit gate and Stop offer each one when a change touches its document; until a
 * pull request does, the item says what waits instead of letting a current convergence state hide
 * it, and once one has waited seven days its reason is `knowledge_proposal_aged`.
 */
export function knowledgeProposalAttentionItems(
  pending: PendingKnowledgeProposals | null | undefined,
): KnowledgeProposalPendingAttentionItemV1[] {
  if (pending === null || pending === undefined) return [];
  const proposals = `${pending.count} stored document proposal${pending.count === 1 ? "" : "s"}`;
  const aged = pending.aged > 0 ? `, ${pending.aged} of them waiting seven days or more` : "";
  return [
    {
      schemaVersion: 1,
      kind: "knowledge_proposal_pending",
      itemId: "knowledge_proposal_pending",
      state: "lervo_debt",
      reasonCode: pending.aged > 0 ? "knowledge_proposal_aged" : "knowledge_proposal_offer_pending",
      count: pending.count,
      byKind: pending.byKind,
      aged: pending.aged,
      since: pending.oldestSince,
      actionOwner: "agent",
      requiresUserAction: false,
      blocking: false,
      instruction: `Lervo debt: ${proposals} (oldest since ${pending.oldestSince}${aged}) wait for a pull request that touches their documents; the commit gate and Stop offer each one then, and nothing waits for the owner.`,
    },
  ];
}

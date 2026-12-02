// Document proposals as operating attention (ADR-0687, delivery.md "Proposals for repository
// documents"): proposals pending 7 days or more raise `knowledge_proposal_aged`, and a proposal
// check that could not finish raises `knowledge_proposal_unchecked`. Both are Lervo debt.
import type {
  KnowledgeProposalAgedAttentionItemV1,
  KnowledgeProposalUncheckedAttentionItemV1,
} from "@lervo/application-contract";
import { openKnowledgeStoreStorage } from "@lervo/project-storage";
import { knowledgeAuthority } from "@lervo/repository-knowledge";
import {
  agedDocumentProposals,
  DocumentProposalBaseUnresolved,
  inspectDocumentProposals,
  readKnowledgeStore,
} from "@lervo/repository-knowledge-runtime";

import { readProposalGateState, type UncheckedProposalGate } from "./knowledge-proposal-state.js";

const BASE_UNRESOLVED = "proposal_base_ref_unresolved";

export interface KnowledgeProposalAttentionInput {
  aged: { count: number; since: string } | null;
  unchecked: UncheckedProposalGate | null;
}

/**
 * What attention reads: the checkout's aged proposals, and the unchecked gate. A store that does not
 * open or read reports no aged item here; convergence and the gate each report that store. A gate
 * state that does not read is itself an unchecked gate. A base branch `origin` does not name is
 * reported here too, so a checkout where no commit gate or `Stop` ran still shows it
 * (pli_b48b4f9e).
 */
export async function readKnowledgeProposalAttention(
  evidenceRoot: string,
  executionRoot: string,
  now: Date,
): Promise<KnowledgeProposalAttentionInput> {
  const unchecked = await readProposalGateState(evidenceRoot).then(
    (state) => state.unchecked,
    (): UncheckedProposalGate => ({
      since: now.toISOString(),
      lastAt: now.toISOString(),
      reason: "knowledge_proposal_state_unreadable",
      count: 1,
    }),
  );
  let baseUnresolved = false;
  const aged = await openKnowledgeStoreStorage(evidenceRoot)
    .then(
      async (storage) => {
        try {
          if (
            knowledgeAuthority(readKnowledgeStore(storage), storage.manifest.projectId) !== "store"
          )
            return null;
          const { proposals } = await inspectDocumentProposals(storage, executionRoot);
          const found = agedDocumentProposals(proposals, now);
          return found.length === 0 ? null : { count: found.length, since: found[0]!.storedAt };
        } catch (error) {
          if (!(error instanceof DocumentProposalBaseUnresolved)) throw error;
          baseUnresolved = true;
          return null;
        } finally {
          await storage.close();
        }
      },
      () => null,
    )
    // An inspection that fails reports no aged item; the gate reports the store it cannot read.
    .catch(() => null);
  // A gate that recorded its own miss already names it; otherwise the base is reported as observed.
  const observed: UncheckedProposalGate | null = baseUnresolved
    ? {
        since: now.toISOString(),
        lastAt: now.toISOString(),
        reason: BASE_UNRESOLVED,
        count: 1,
      }
    : null;
  return { aged, unchecked: unchecked ?? observed };
}

function uncheckedInstruction(unchecked: UncheckedProposalGate): string {
  if (unchecked.reason === BASE_UNRESOLVED)
    return `Lervo debt: origin names no default branch in this checkout (${BASE_UNRESOLVED}, seen ${unchecked.since}), so no stored document proposal is offered, settled, or aged here. \`git remote set-head origin --auto\` or a fetch of origin's default branch clears it.`;
  return `Lervo debt: ${unchecked.count} proposal check${unchecked.count === 1 ? "" : "s"} at the commit gate or Stop could not finish (${unchecked.reason}) since ${unchecked.since}; nothing was offered or passed as checked. The next check that finishes clears this.`;
}

export function knowledgeProposalAttentionItems(
  input: KnowledgeProposalAttentionInput | null | undefined,
): (KnowledgeProposalAgedAttentionItemV1 | KnowledgeProposalUncheckedAttentionItemV1)[] {
  const items: (
    KnowledgeProposalAgedAttentionItemV1 | KnowledgeProposalUncheckedAttentionItemV1
  )[] = [];
  if (input?.aged != null)
    items.push({
      schemaVersion: 1,
      kind: "knowledge_proposal_aged",
      itemId: "knowledge_proposal_aged",
      state: "lervo_debt",
      reasonCode: "knowledge_proposal_aged",
      count: input.aged.count,
      since: input.aged.since,
      actionOwner: "agent",
      requiresUserAction: false,
      blocking: false,
      instruction: `Lervo debt: ${input.aged.count} stored document proposal${input.aged.count === 1 ? "" : "s"} unapplied for 7 days or more (oldest stored ${input.aged.since}). The commit gate offers each when a change touches its document; \`lervo knowledge proposal list\` shows them, and nothing waits for the owner.`,
    });
  if (input?.unchecked != null)
    items.push({
      schemaVersion: 1,
      kind: "knowledge_proposal_unchecked",
      itemId: "knowledge_proposal_unchecked",
      state: "lervo_debt",
      reasonCode: input.unchecked.reason,
      count: input.unchecked.count,
      since: input.unchecked.since,
      actionOwner: "agent",
      requiresUserAction: false,
      blocking: false,
      instruction: uncheckedInstruction(input.unchecked),
    });
  return items;
}

/** ADR-0687: stored proposals and their gate are the knowledge store's own work, never the owner's. */
export function knowledgeProposalStep(item: { kind: string; since: string }) {
  return {
    actor: "knowledge store",
    waitingSince: item.since,
    recommendation:
      item.kind === "knowledge_proposal_aged"
        ? "Apply or decline each proposal when a pull request next touches its document"
        : "Let the next proposal check at the commit gate or Stop finish",
    inspectCommand: "lervo knowledge proposal list",
  };
}

import type {
  KnowledgeConvergenceContinuityAttentionItemV1,
  KnowledgeConvergenceOwnerAttentionItemV1,
  KnowledgePublicationAttentionItemV1,
  OperatingAttentionItemV1,
} from "@lervo/application-contract";
import {
  defaultConvergenceContinuityPolicyPath,
  inspectConvergenceContinuity,
  readConvergenceOwnerFence,
  readKnowledgeSupersessionLedger,
  readLocalBaseRecord,
  type LocalBaseRecord,
} from "@lervo/repository-knowledge-runtime";

import {
  convergenceOwnerHubRetired,
  convergenceOwnerRemediation,
} from "./knowledge-convergence-owner-remediation.js";
import {
  convergenceSourceAttentionItems,
  readConvergenceSource,
  type UnreadConvergenceSource,
} from "./convergence-source-attention.js";
import { readConvergenceStageHoldDebt } from "./convergence-stage-hold-debt.js";
import { continuityAttentionItems } from "./knowledge-continuity-attention.js";
import {
  knowledgeStoreMoveAttentionItem,
  knowledgeStoreMovePending,
} from "./knowledge-store-move-attention.js";
import { localBaseAttentionItems } from "./local-base-attention.js";

/** ADR-0466 private state the attention projection reads; absent files mean nothing to report. */
export interface KnowledgeConvergenceAttentionInput {
  owner: Awaited<ReturnType<typeof readConvergenceOwnerFence>>;
  /** Superseded knowledge commits this checkout could not drop; absent means none. */
  supersession?: Awaited<ReturnType<typeof readKnowledgeSupersessionLedger>>;
  /** ADR-0469 continuity findings of this checkout; `unread` names it when it failed. */
  continuity?: Awaited<ReturnType<typeof inspectConvergenceContinuity>> | null;
  /** Convergence stages a conversation has held for more than a day; `unread` names it when it failed. */
  stageHolds?: readonly KnowledgeConvergenceContinuityAttentionItemV1[] | null;
  /** The parts above that could not be read, so what they hold is unknown. */
  unread?: readonly UnreadConvergenceSource[];
  /** ADR-0704: the base branch record the resident keeps; absent means nothing to report. */
  localBase?: LocalBaseRecord;
  /** ADR-0708: background knowledge work waits for the move to the store; absent means it does not. */
  storeMovePending?: boolean;
}

export async function readKnowledgeConvergenceAttention(
  root: string,
): Promise<KnowledgeConvergenceAttentionInput> {
  const [owner, supersession, continuity, stageHolds, localBase, storeMovePending] =
    await Promise.all([
      readConvergenceOwnerFence(root),
      readKnowledgeSupersessionLedger(root),
      readConvergenceSource(
        "continuity",
        inspectConvergenceContinuity({
          repositoryRoot: root,
          policyPath: defaultConvergenceContinuityPolicyPath(),
        }),
      ),
      readConvergenceSource("stage_holds", readConvergenceStageHoldDebt(root)),
      readLocalBaseRecord(root),
      // A store that does not read is reported as `owner_rule_store_unreadable`.
      knowledgeStoreMovePending(root).catch(() => false),
    ]);
  return {
    owner,
    supersession,
    continuity: continuity.value,
    stageHolds: stageHolds.value,
    unread: [stageHolds.unread, continuity.unread].filter((part) => part !== null),
    localBase,
    storeMovePending,
  };
}

/** Why superseded knowledge commits stayed on the branch; the replica cycle retries each. */
const SUPERSESSION_HELD_INSTRUCTIONS: Record<string, string> = {
  not_on_branch:
    "superseded Lervo Knowledge commits remain while HEAD is detached or a Git operation is in progress; the next replica cycle on the branch drops them.",
  under_other_work:
    "superseded Lervo Knowledge commits sit below other commits on this branch, so Lervo does not rewrite them and replication waits; a backup ref under refs/lervo/knowledge-superseded keeps them, and the replica cycle drops them once they are the branch tip.",
  worktree_conflict:
    "superseded Lervo Knowledge commits remain while uncommitted edits touch the same paths; the next replica cycle after those edits are committed drops them.",
};

/**
 * At most one ownership item, one item for a pending store move, the ADR-0704 local base items,
 * one held-supersession item, one item per part that did not read, and the bounded ADR-0469
 * continuity items. ADR-0708 retired knowledge publication and its items.
 */
export function knowledgeConvergenceAttentionItems(
  input: KnowledgeConvergenceAttentionInput,
): OperatingAttentionItemV1[] {
  const items: OperatingAttentionItemV1[] = [];
  const verdict = input.owner?.verdict;
  if (verdict !== undefined && (verdict.role === "unverifiable" || verdict.role === "contended")) {
    // ADR-0561: the resident observes ownership again every cycle, and a contended standalone
    // host yields until the other host's lease window passes. ADR-0694: a hand-written owner file
    // that still names the retired Hub is the operator's to change; Lervo never rewrites it.
    const operator = convergenceOwnerHubRetired(verdict);
    const remediation = convergenceOwnerRemediation(verdict)!;
    const item: KnowledgeConvergenceOwnerAttentionItemV1 = {
      schemaVersion: 1,
      kind: "knowledge_convergence_owner",
      itemId: `knowledge_convergence_owner_${verdict.role}`,
      state: "lervo_debt",
      role: verdict.role,
      reason: verdict.reason,
      failureCode: verdict.failureCode ?? null,
      httpStatus: verdict.httpStatus ?? null,
      holderLabel: verdict.holder?.label ?? null,
      observedAt: verdict.observedAt,
      actionOwner: operator ? "user" : "host resident",
      requiresUserAction: operator,
      blocking: false,
      instruction: operator
        ? `Notice: ${remediation} Lervo continues every stage that does not commit knowledge.`
        : `Lervo debt: ${verdict.failureCode ?? verdict.reason}. The resident stays read-only for knowledge commits and observes ownership again on every cycle; nothing waits for the owner. Inspect with lervo knowledge convergence owner status.`,
      recordedInstruction: remediation,
    };
    items.push(item);
  }
  if (input.storeMovePending === true) items.push(knowledgeStoreMoveAttentionItem());
  items.push(...localBaseAttentionItems(input.localBase ?? {}));
  const held = input.supersession?.held ?? null;
  if (held !== null) {
    const item: KnowledgePublicationAttentionItemV1 = {
      schemaVersion: 1,
      kind: "knowledge_publication",
      itemId: "knowledge_publication_knowledge_supersession_held",
      // ADR-0561: the replica cycle drops the commits once the branch allows it; Lervo debt.
      state: "lervo_debt",
      failureCode: "knowledge_supersession_held",
      detail: `${held.commitCount} superseded commit(s) held: ${held.reason}`,
      pullRequestUrl: null,
      occurrences: 1,
      firstObservedAt: held.observedAt,
      actionOwner: "host resident",
      requiresUserAction: false,
      blocking: false,
      instruction: `Lervo debt: ${SUPERSESSION_HELD_INSTRUCTIONS[held.reason]!}`,
    };
    items.push(item);
  }
  items.push(
    ...convergenceSourceAttentionItems(input.unread ?? []),
    ...continuityAttentionItems(
      input.continuity?.findings ?? [],
      input.continuity?.state?.observedAt ?? null,
    ),
    ...(input.stageHolds ?? []),
  );
  return items;
}

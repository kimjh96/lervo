import type {
  OperatingAttentionItemV1,
  RepositoryHealthAttentionV1,
} from "@lervo/application-contract";
import { messageText } from "@lervo/message-catalog";

import { checkSlotStep } from "./check-slot-attention.js";
import { conversationCleanupStep } from "./conversation-cleanup-attention.js";
import { documentFreshnessStep } from "./document-freshness-attention.js";
import { ATTENTION_COMMAND, CONVERGENCE_DOCTOR_COMMAND } from "./attention-inspect-commands.js";
import { everyReplyStep } from "./every-reply-attention.js";
import { ownerRuleTurnStep } from "./turn-judgment-attention.js";
import { ownerRuleUnenforcedStep } from "./owner-rule-enforcement-attention.js";
import { denialEffectStep } from "./denial-effect-attention.js";
import { workstreamStep } from "./operating-attention-workstream-step.js";
import { heldEffectStep } from "./held-effect-attention-step.js";
import { hookStep } from "./hook-attention-step.js";
import { instructionCaptureStep } from "./instruction-capture-attention.js";
import { ownerStep } from "./operating-attention-owner-step.js";
import { knowledgeCycleSlotStep } from "./knowledge-cycle-slot.js";
import {
  isKnowledgeStoreMoveItem,
  knowledgeStoreMoveStep,
} from "./knowledge-store-move-attention.js";
import { knowledgeStopUnshownStep } from "./knowledge-stop-unshown-attention.js";
import { failedStep } from "./failed-step-attention.js";
import { unreadConvergenceSourceStep } from "./convergence-source-attention.js";
import { knowledgeProposalStep } from "./knowledge-proposal-attention.js";
import { launchRecordsStep } from "./launch-records-attention.js";
import {
  isTerminalIntegrationItem,
  terminalIntegrationStep,
} from "./terminal-integration-repair.js";
import { workStep } from "./work-attention-items.js";
import { KNOWLEDGE_RESIDENT_ACTOR } from "./knowledge-resident-actor.js";

/** What an item's holder does next, when no other module names that item's step. */
const RECOVER_STEP = "Recover within the existing delegation";
const RESTORE_CONTINUITY_STEP = "Restore continuity within the installed policy limits";
/** Kinds the owner reads without being asked to act: `actionOwner` is the user, and nothing waits. */
const OWNER_READS = new Set<OperatingAttentionItemV1["kind"]>([
  "owner_rule_unenforced",
  "denial_effects_unaudited",
]);

/** Authority comes from structured state, never from words such as 'review' in an instruction. */
export function attributeOperatingAttention(
  item: OperatingAttentionItemV1,
  now: Date,
): OperatingAttentionItemV1 {
  const prior = item.attribution;
  let actor = "resident";
  let consequence: string | null = null;
  let recommendation = RECOVER_STEP;
  let inspectCommand = ATTENTION_COMMAND;
  let waitingSince: string | null = null;
  switch (item.kind) {
    case "workstream_approval":
    case "workstream_decision":
    case "workstream_blocker":
      ({ actor, recommendation, inspectCommand } = workstreamStep(item, recommendation));
      break;
    // ADR-0561: freshness never waits for the owner; held work is Lervo debt with backoff.
    case "document_freshness_candidate":
    case "document_freshness_blocked":
      ({ actor, waitingSince, recommendation, inspectCommand } = documentFreshnessStep(item));
      break;
    // ADR-0561: instruction capture never waits for the owner; each item is Lervo debt.
    case "durable_instruction_candidate":
    case "captured_decision":
    case "cited_section_diverged":
    case "instruction_capture_blocked":
    case "terminal_texts_unread":
    case "owner_words_dropped":
    case "owner_turns_too_long":
    case "owner_turns_unread":
      ({ actor, waitingSince, recommendation, inspectCommand } = instructionCaptureStep(item));
      break;
    case "heavy_check_queue":
      ({ actor, waitingSince, recommendation, inspectCommand } = checkSlotStep(item));
      break;
    case "agent_memory_step_failed":
    case "knowledge_observer_failed":
    case "turn_settlement_failed":
    case "knowledge_lifecycle_recording_failed":
    case "owner_turn_step_failed":
    case "detached_run_record_unreadable":
    case "private_records_set_aside":
    case "turn_left_unchecked":
    case "unchecked_turns_unreadable":
    case "instruction_capture_source_unreadable":
      ({ actor, waitingSince, recommendation } = failedStep(item));
      break;
    case "held_effect":
      ({ actor, waitingSince, recommendation, inspectCommand } = heldEffectStep(item));
      break;
    case "knowledge_proposal_aged":
    case "knowledge_proposal_unchecked":
    case "knowledge_links_proposed":
      ({ actor, waitingSince, recommendation, inspectCommand } = knowledgeProposalStep(item));
      break;
    case "git_hook_skipped_user_owned":
    case "git_push_verify_skipped":
    case "repository_rule_set_missed":
    case "hook_delivery_unfinished":
    case "linked_worktree_hooks_outdated":
      ({ actor, waitingSince, recommendation } = hookStep(item));
      break;
    // ADR-0728 and ADR-0729: an agent's to act on in a reviewed change; never the owner's wait.
    case "conversation_language_mismatch":
    case "every_reply_rules_large":
      ({ actor, waitingSince, recommendation, inspectCommand } = everyReplyStep(item));
      break;
    // ADR-0738, ADR-0744: the agent keeps the rule; the owner reads a third repeat. ADR-0757: the
    // owner repairs a judgment record Lervo could not read.
    case "owner_rule_violated":
    case "rule_compliance_unchecked":
    case "owner_rule_repeated":
    case "turn_judgments_unreadable":
      ({ actor, consequence, waitingSince, recommendation, inspectCommand } =
        ownerRuleTurnStep(item));
      break;
    // ADR-0743: the owner reads which rules no point checks; nothing waits on an answer.
    case "owner_rule_unenforced":
      ({ actor, waitingSince, recommendation, inspectCommand } = ownerRuleUnenforcedStep(item));
      break;
    // ADR-0761: the agent undoes an effect the hook missed; the owner reads turns not audited.
    case "owner_rule_denial_missed":
    case "denial_effects_unaudited":
      ({ actor, consequence, waitingSince, recommendation, inspectCommand } =
        denialEffectStep(item));
      break;
    case "structural_concept_near_bound":
      ({ actor, waitingSince, recommendation } = structuralConceptStep(item));
      break;
    case "git_index_lock_stale":
    case "knowledge_save_kept":
    case "agent_memory_unattributed":
    case "workspace_worktree_foreign":
    case "cli_resident_stale":
    case "session_block_large":
    case "session_block_unsupported":
    case "session_block_unchecked":
      ({ actor, consequence, waitingSince, recommendation, inspectCommand } = ownerStep(item));
      break;
    case "canonicalization_review":
    case "document_freshness_applied":
    case "knowledge_cycle_slot":
    case "knowledge_cycle_slot_unreadable":
    case "knowledge_stop_unshown":
    case "knowledge_stop_unshown_unreadable":
    case "knowledge_convergence_continuity":
    case "knowledge_publication":
    case "knowledge_lifecycle":
      ({ actor, waitingSince, recommendation, inspectCommand } = knowledgeResidentStep(item));
      break;
    case "knowledge_convergence_owner":
      ({ actor, consequence, waitingSince, recommendation, inspectCommand } =
        convergenceOwnerStep(item));
      break;
    case "repository_replica_divergence":
      ({ actor, waitingSince, recommendation } = replicaDivergenceStep(item));
      break;
    // ADR-0695: the sweep reports after the fact; nothing waits for the owner but its own file.
    case "conversations_cleaned":
    case "conversations_unrecoverable":
    case "conversation_cleanup_degraded":
      ({ actor, consequence, waitingSince, recommendation } = conversationCleanupStep(item));
      break;
    // ADR-0869: Lervo reports what it took back; only an unlistable folder waits for the owner.
    case "launch_records_set_aside":
      ({ actor, consequence, waitingSince, recommendation } = launchRecordsStep(item));
      break;
    // ADR-0700: what waits for the owner, and repositories where nobody is called.
    case "work_for_owner":
    case "work_records_unavailable":
    case "work_records_unmoved":
    case "turns_wait_for_memory":
    case "work_ledger_fold_unkept":
      ({ actor, consequence, waitingSince, recommendation, inspectCommand } = workStep(item));
      break;
    default: {
      // Every kind is handled above; a new kind fails to compile here until it names its owner.
      const unhandled: never = item;
      void unhandled;
    }
  }
  if (prior?.waitingSince) waitingSince = prior.waitingSince;
  return attributed(
    item,
    { actor, consequence, recommendation, inspectCommand, waitingSince },
    now,
  );
}

/** ADR-0561: the coordinator backs up the losing side and prefers the configured one itself. */
function replicaDivergenceStep(
  item: Extract<OperatingAttentionItemV1, { kind: "repository_replica_divergence" }>,
) {
  return {
    actor: "replica coordinator",
    waitingSince: item.openedAt,
    recommendation: "Save the losing side to a backup branch and apply the configured side",
  };
}

/** What knowledge upkeep works through, except old hook files; nothing waits on the owner. */
function knowledgeResidentStep(
  item: Extract<
    OperatingAttentionItemV1,
    {
      kind:
        | "canonicalization_review"
        | "document_freshness_applied"
        | "knowledge_cycle_slot"
        | "knowledge_cycle_slot_unreadable"
        | "knowledge_stop_unshown"
        | "knowledge_stop_unshown_unreadable"
        | "knowledge_convergence_continuity"
        | "knowledge_publication"
        | "knowledge_lifecycle";
    }
  >,
) {
  switch (item.kind) {
    // ADR-0561: the background canonical reviewer resolves every candidate; none waits for the owner.
    case "canonicalization_review":
      return {
        actor: "canonical reviewer",
        waitingSince: item.createdAt,
        recommendation: messageText("attention.canonicalReview.next"),
        inspectCommand: `lervo knowledge canonicalization status ${item.candidateId} --json`,
      };
    case "document_freshness_applied":
      return {
        actor: "resident freshness cycle",
        waitingSince: null,
        recommendation: RECOVER_STEP,
        inspectCommand: "lervo knowledge freshness status",
      };
    case "knowledge_cycle_slot":
    case "knowledge_cycle_slot_unreadable":
      return knowledgeCycleSlotStep(item);
    // ADR-0852 decision 7: a stop found after it ended.
    case "knowledge_stop_unshown":
    case "knowledge_stop_unshown_unreadable":
      return { ...knowledgeStopUnshownStep(item), inspectCommand: ATTENTION_COMMAND };
    // ADR-0561: continuity renews within the installed policy limits; held continuity is debt.
    case "knowledge_convergence_continuity":
      // ADR-0708: this wait ends only with the move, which the resident never makes.
      if (isKnowledgeStoreMoveItem(item)) return knowledgeStoreMoveStep();
      return (
        unreadConvergenceSourceStep(item) ?? {
          actor: KNOWLEDGE_RESIDENT_ACTOR,
          waitingSince: item.observedAt,
          recommendation: RESTORE_CONTINUITY_STEP,
          inspectCommand: CONVERGENCE_DOCTOR_COMMAND,
        }
      );
    // ADR-0708: publication is retired; this kind now carries held supersession and the
    // ADR-0704 local base items, which the resident works through itself.
    case "knowledge_publication":
      return {
        actor: KNOWLEDGE_RESIDENT_ACTOR,
        waitingSince: item.firstObservedAt,
        recommendation: RECOVER_STEP,
        inspectCommand: "lervo knowledge convergence owner status",
      };
    case "knowledge_lifecycle":
      // ADR-0708: only a foreground upgrade writes the hook files, so the resident never ends that.
      if (isTerminalIntegrationItem(item))
        return { ...terminalIntegrationStep(item), inspectCommand: ATTENTION_COMMAND };
      return {
        actor: "resident",
        waitingSince: null,
        recommendation: RECOVER_STEP,
        inspectCommand: ATTENTION_COMMAND,
      };
  }
}

/** The item with its attribution: the owner acts only when a consequence is the owner's. */
function attributed(
  item: OperatingAttentionItemV1,
  step: {
    actor: string;
    consequence: string | null;
    recommendation: string;
    inspectCommand: string;
    waitingSince: string | null;
  },
  now: Date,
): OperatingAttentionItemV1 {
  const { actor, consequence, recommendation, inspectCommand, waitingSince } = step;
  const requiresUserAction = consequence !== null && item.state !== "stale";
  const attribution: RepositoryHealthAttentionV1 = {
    itemId: item.itemId,
    kind: item.kind,
    actor: requiresUserAction ? "owner" : actor,
    requiresUserAction,
    consequence: requiresUserAction ? consequence : null,
    recommendation,
    inspectCommand,
    waitingSince,
    ageMilliseconds: waitedMilliseconds(waitingSince, now),
  };
  return {
    ...item,
    actionOwner:
      requiresUserAction || OWNER_READS.has(item.kind)
        ? "user"
        : actor.includes("reviewer")
          ? "reviewer"
          : "agent",
    requiresUserAction,
    blocking:
      item.state !== "stale" && (requiresUserAction || item.kind === "workstream_blocker")
        ? item.blocking
        : false,
    attribution,
    recordedInstruction: item.recordedInstruction ?? item.instruction,
    instruction:
      requiresUserAction || item.state === "stale"
        ? item.instruction
        : `${actor}: ${recommendation}. Inspect with ${inspectCommand}.`,
  };
}

/** How long an item has waited, or null when its start is unknown, unreadable, or in the future. */
function waitedMilliseconds(waitingSince: string | null, now: Date): number | null {
  if (waitingSince === null) return null;
  const since = Date.parse(waitingSince);
  if (!Number.isFinite(since) || since > now.getTime()) return null;
  return Math.max(0, now.getTime() - since);
}

/** A concept nearing the registry's bound: Lervo still writes and reads it; nothing waits. */
function structuralConceptStep(
  item: Extract<OperatingAttentionItemV1, { kind: "structural_concept_near_bound" }>,
) {
  return {
    actor: "knowledge compiler",
    waitingSince: null,
    recommendation: `Before the concept reaches ${item.boundBytes} bytes, rework ${item.documentPath ?? "its document"} or what its concept lists; at the bound the compile refuses it, naming it`,
  };
}

/**
 * ADR-0561: the resident observes ownership again every cycle. ADR-0694: only a hand-written
 * owner file that still names the retired Hub is the owner's to change; it lives under the host's
 * .lervo/state, so only the owner removes it.
 */
function convergenceOwnerStep(
  item: Extract<OperatingAttentionItemV1, { kind: "knowledge_convergence_owner" }>,
): {
  actor: string;
  consequence: string | null;
  waitingSince: string | null;
  recommendation: string;
  inspectCommand: string;
} {
  const retired = item.reason === "convergence_owner_hub_retired";
  return {
    actor: retired ? "owner" : KNOWLEDGE_RESIDENT_ACTOR,
    consequence: retired ? "owner_host_file" : null,
    waitingSince: item.observedAt,
    recommendation: retired
      ? "Remove the hand-written owner file that names the retired Hub"
      : "Observe ownership again on the next cycle",
    inspectCommand: "lervo knowledge convergence owner status",
  };
}

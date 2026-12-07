import type {
  OperatingAttentionItemV1,
  RepositoryHealthAttentionV1,
} from "@lervo/application-contract";

import { checkSlotStep } from "./check-slot-attention.js";
import { CLI_RESIDENT_LABEL } from "./cli-resident-attention.js";
import { documentFreshnessStep } from "./document-freshness-attention.js";
import { everyReplyStep } from "./every-reply-attention.js";
import { ownerRuleTurnStep } from "./turn-judgment-attention.js";
import { ownerRuleUnenforcedStep } from "./owner-rule-enforcement-attention.js";
import { workstreamStep } from "./operating-attention-workstream-step.js";
import { hookStep } from "./hook-attention-step.js";
import { instructionNoticeStep } from "./instruction-capture-attention.js";
import { knowledgeProposalStep } from "./knowledge-proposal-attention.js";
import { sessionBlockStep } from "./session-block-attention.js";
import { workStep } from "./work-attention-items.js";

const ATTENTION = "lervo application attention --json";
/** Kinds the owner reads without being asked to act: `actionOwner` is the user, and nothing waits. */
const OWNER_READS = new Set<OperatingAttentionItemV1["kind"]>(["owner_rule_unenforced"]);

/** Authority comes from structured state, never from words such as 'review' in an instruction. */
export function attributeOperatingAttention(
  item: OperatingAttentionItemV1,
  now: Date,
): OperatingAttentionItemV1 {
  const prior = item.attribution;
  let actor = "resident";
  let consequence: string | null = null;
  let recommendation = "Recover within the existing delegation";
  let inspectCommand = ATTENTION;
  let waitingSince: string | null = null;
  switch (item.kind) {
    case "workstream_approval":
    case "workstream_decision":
    case "workstream_blocker":
      ({ actor, recommendation, inspectCommand } = workstreamStep(item, recommendation, ATTENTION));
      break;
    // ADR-0561: the background canonical reviewer resolves every candidate; none waits for the owner.
    case "canonicalization_review":
      actor = "canonical reviewer";
      waitingSince = item.createdAt;
      recommendation = "Resolve the candidate in the next background review";
      inspectCommand = `lervo knowledge canonicalization status ${item.candidateId} --json`;
      break;
    // ADR-0561: freshness never waits for the owner; held work is Lervo debt with backoff.
    case "document_freshness_candidate":
    case "document_freshness_blocked":
      ({ actor, waitingSince, recommendation, inspectCommand } = documentFreshnessStep(item));
      break;
    case "document_freshness_applied":
      actor = "resident freshness cycle";
      inspectCommand = "lervo knowledge freshness status";
      break;
    // ADR-0561: instruction capture never waits for the owner; each item is Lervo debt.
    case "durable_instruction_candidate":
      actor = "knowledge resident";
      waitingSince = item.createdAt ?? null;
      recommendation = "Apply the stored owner rule in the next cycle";
      inspectCommand = `lervo knowledge instruction status ${item.candidateId}`;
      break;
    case "captured_decision":
      actor = "knowledge resident";
      waitingSince = item.capturedAt;
      recommendation =
        item.heldKind === "decision"
          ? "Document the owner decision once it can be grounded as a canonical rule"
          : "Keep the rejected rule as debt until the owner states it again";
      inspectCommand = "lervo knowledge instruction capture";
      break;
    case "terminal_texts_unread":
    case "owner_words_dropped":
      ({ actor, waitingSince, recommendation } = instructionNoticeStep(item));
      break;
    case "heavy_check_queue":
      ({ actor, waitingSince, recommendation, inspectCommand } = checkSlotStep(item));
      break;
    case "instruction_capture_blocked":
      actor = "knowledge resident";
      waitingSince = item.since;
      recommendation = "Assess queued owner turns once a convergence delegation is active";
      inspectCommand = "lervo knowledge convergence doctor --json";
      break;
    // Owner rule rule_71ba2fb3: the resident runs the step again; nobody waits on the item.
    case "agent_memory_step_failed":
      actor = "knowledge resident";
      waitingSince = item.firstAt;
      recommendation = `Run ${item.step} again when it is next due; if it keeps failing, fix the cause in its module`;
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
    case "gh_pr_merge_release_held":
    case "repository_rule_set_missed":
      ({ actor, waitingSince, recommendation } = hookStep(item));
      break;
    // ADR-0728 and ADR-0729: an agent's to act on in a reviewed change; never the owner's wait.
    case "conversation_language_mismatch":
    case "every_reply_rules_large":
      ({ actor, waitingSince, recommendation, inspectCommand } = everyReplyStep(item));
      break;
    // ADR-0738, ADR-0744: the agent keeps the rule; the owner reads a third repeat.
    case "owner_rule_violated":
    case "rule_compliance_unchecked":
    case "owner_rule_repeated":
      ({ actor, waitingSince, recommendation, inspectCommand } = ownerRuleTurnStep(item));
      break;
    // ADR-0743: the owner reads which rules no point checks; nothing waits on an answer.
    case "owner_rule_unenforced":
      ({ actor, waitingSince, recommendation, inspectCommand } = ownerRuleUnenforcedStep(item));
      break;
    case "structural_concept_near_bound":
      ({ actor, waitingSince, recommendation } = structuralConceptStep(item));
      break;
    case "git_index_lock_stale":
    case "agent_memory_unattributed":
    case "workspace_worktree_foreign":
    case "cli_resident_stale":
    case "session_block_large":
    case "session_block_unsupported":
    case "session_block_unchecked":
      ({ actor, consequence, waitingSince, recommendation, inspectCommand } = ownerStep(item));
      break;
    case "knowledge_convergence_continuity":
      ({ actor, waitingSince, recommendation, inspectCommand } = continuityStep(item));
      break;
    case "knowledge_convergence_owner":
      ({ actor, consequence, waitingSince, recommendation, inspectCommand } =
        convergenceOwnerStep(item));
      break;
    // ADR-0708: publication is retired; this kind now carries held supersession and the
    // ADR-0704 local base items, which the resident works through itself.
    case "knowledge_publication":
      actor = "knowledge resident";
      waitingSince = item.firstObservedAt;
      inspectCommand = "lervo knowledge convergence owner status";
      break;
    // ADR-0561: the coordinator backs up the losing side and prefers the configured one itself.
    case "repository_replica_divergence":
      actor = "replica coordinator";
      waitingSince = item.openedAt;
      recommendation = "Save the losing side to a backup branch and apply the configured side";
      break;
    // The resident retries a knowledge lifecycle issue within its delegation: the defaults hold.
    case "knowledge_lifecycle":
      break;
    // ADR-0695: the sweep reports after the fact; nothing waits for the owner but its own file.
    case "conversations_cleaned":
    case "conversations_unrecoverable":
    case "conversation_cleanup_degraded":
      ({ actor, consequence, waitingSince, recommendation } = conversationCleanupStep(item));
      break;
    // ADR-0700: what waits for the owner, and repositories where nobody is called.
    case "work_for_owner":
    case "work_records_unavailable":
    case "work_records_unmoved":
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

/** ADR-0561: continuity renews within the installed policy limits; held continuity is Lervo debt. */
function continuityStep(
  item: Extract<OperatingAttentionItemV1, { kind: "knowledge_convergence_continuity" }>,
) {
  return {
    actor: "knowledge resident",
    waitingSince: item.observedAt,
    recommendation: "Restore continuity within the installed policy limits",
    inspectCommand: "lervo knowledge convergence doctor --json",
  };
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

/** ADR-0700: who acts on what the closing of finished conversations left, and what they do. */
function conversationCleanupStep(
  item: Extract<
    OperatingAttentionItemV1,
    {
      kind:
        "conversations_cleaned" | "conversations_unrecoverable" | "conversation_cleanup_degraded";
    }
  >,
) {
  const actor = "conversation cleanup";
  if (item.kind === "conversations_cleaned")
    return {
      actor,
      consequence: null,
      waitingSince: item.since,
      recommendation: `Mention the ${[
        ...(item.count === 0 ? [] : [`${item.count} closed conversations`]),
        ...(item.prunedBranches === undefined ? [] : [`${item.prunedBranches} deleted branches`]),
      ].join(" and ")} in the turn report; lervo workspace sweep acknowledge marks them seen`,
    };
  if (item.kind === "conversations_unrecoverable")
    return {
      actor,
      consequence: null,
      waitingSince: item.since,
      recommendation: `${item.closed ? "Left" : "Open"}: ${item.path} (${item.reason})`,
    };
  return {
    // The file holds the commands that bring conversations back, so only the owner moves it.
    actor: "owner",
    consequence: "owner_host_file" as const,
    waitingSince: item.since,
    recommendation: "Move conversation-cleanup.json aside, keeping its restore commands",
  };
}

/** How long an item has waited, or null when its start is unknown, unreadable, or in the future. */
function waitedMilliseconds(waitingSince: string | null, now: Date): number | null {
  if (waitingSince === null) return null;
  const since = Date.parse(waitingSince);
  if (!Number.isFinite(since) || since > now.getTime()) return null;
  return Math.max(0, now.getTime() - since);
}

/** ADR-0561: a held foreground effect is Lervo debt retried by the next run, never owner work. */
function heldEffectStep(item: Extract<OperatingAttentionItemV1, { kind: "held_effect" }>) {
  return {
    actor: item.effect === "capability_install" ? "capability installer" : "repository upgrade",
    waitingSince: item.since,
    recommendation:
      item.reasonCode === "owner_hold" || item.reasonCode === "owner_restored"
        ? "Held by the owner; lervo repository release --root <repository> releases it"
        : `Retry ${item.subject} once its plan or provider changes`,
    inspectCommand:
      item.effect === "capability_install" ? "lervo capability list" : "lervo upgrade",
  };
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
 * The owner's own step for an item Lervo must not resolve itself: Lervo never deletes the owner's
 * file, stops the owner's process, or upgrades the owner's provider CLI. A session block that is
 * only long is the agents' to shorten, and one a probe could not check is asked again (ADR-0728).
 */
function ownerStep(
  item: Extract<
    OperatingAttentionItemV1,
    {
      kind:
        | "git_index_lock_stale"
        | "agent_memory_unattributed"
        | "workspace_worktree_foreign"
        | "cli_resident_stale"
        | "session_block_large"
        | "session_block_unsupported"
        | "session_block_unchecked";
    }
  >,
) {
  if (
    item.kind === "session_block_large" ||
    item.kind === "session_block_unsupported" ||
    item.kind === "session_block_unchecked"
  )
    return sessionBlockStep(item);
  if (item.kind === "workspace_worktree_foreign")
    return {
      // The directory may hold an agent's work, so Lervo neither removes it nor works around it.
      actor: "owner",
      consequence: "owner_host_file",
      waitingSince: null,
      recommendation: `Restore ${item.path} as a worktree of the repository, or move it away`,
      inspectCommand: ATTENTION,
    };
  // ADR-0693: a hook cannot repair the host's launch records; only the owner can look at them.
  if (item.kind === "agent_memory_unattributed")
    return item.recoveredAt === null
      ? {
          actor: "owner",
          consequence: "owner_host_file",
          waitingSince: item.since,
          recommendation: "Make the hosted launch records readable again",
          inspectCommand: ATTENTION,
        }
      : {
          // Recovered: nothing brings the lost memory back, so the item only tells what was lost.
          actor: "agent memory",
          consequence: null,
          waitingSince: item.recoveredAt,
          recommendation: `Name the ${item.captures} uncaptured turns in the turn report; their memory is not recovered`,
          inspectCommand: ATTENTION,
        };
  return item.kind === "git_index_lock_stale"
    ? {
        actor: "owner",
        consequence: "owner_repository_file",
        waitingSince: item.since,
        recommendation: `Remove the stale Git index lock ${item.path}`,
        inspectCommand: "lervo upgrade",
      }
    : {
        // ADR-0685: the resident hosts the owner's work, so only the owner chooses when it restarts.
        actor: "owner",
        consequence: "owner_process",
        waitingSince: item.since,
        recommendation: `Restart ${CLI_RESIDENT_LABEL[item.resident]} (pid ${item.processId}) when you choose`,
        inspectCommand: ATTENTION,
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
    actor: retired ? "owner" : "knowledge resident",
    consequence: retired ? "owner_host_file" : null,
    waitingSince: item.observedAt,
    recommendation: retired
      ? "Remove the hand-written owner file that names the retired Hub"
      : "Observe ownership again on the next cycle",
    inspectCommand: "lervo knowledge convergence owner status",
  };
}

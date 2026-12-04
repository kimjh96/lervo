import type {
  OperatingAttentionItemV1,
  RepositoryHealthAttentionV1,
} from "@lervo/application-contract";

import { CLI_RESIDENT_LABEL } from "./cli-resident-attention.js";
import { documentFreshnessStep } from "./document-freshness-attention.js";
import { knowledgeProposalStep } from "./knowledge-proposal-attention.js";
import { knowledgePublicationStep } from "./knowledge-publication-step.js";
import { workStep } from "./work-attention-items.js";

const ATTENTION = "lervo application attention --json";

/** The owner's notice-only recovery for each Hub credential Lervo cannot create itself. */
const HUB_CREDENTIAL_RECOVERY: Readonly<Record<string, string>> = {
  hub_forbidden:
    "Grant bounded workspace.read and workspace.coordinate for the configured Hub scope",
  hub_unauthorized: "Replace the rejected Hub token for the configured project and destination",
  token_file_unreadable: "Restore owner-only access to the configured Hub token file",
};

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
    // ADR-0561: a recorded approval is Lervo debt; the working agent cross-checks the effect,
    // makes it reversible, applies it, and reports it instead of waiting for the owner.
    case "workstream_approval":
      actor = "working agent";
      recommendation = `Cross-check, back up, and apply ${item.approvalId}, then report it`;
      inspectCommand = "lervo workstream current --context";
      break;
    case "workstream_decision":
      actor = "principal proxy";
      recommendation = item.recommendedChoiceId ?? "Classify the consequence before escalation";
      inspectCommand = "lervo workstream current --context";
      break;
    case "workstream_blocker":
      actor = "working agent";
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
      actor = "knowledge resident";
      waitingSince = item.since;
      recommendation = "None: rules come from what the owner writes in the app";
      break;
    case "owner_words_dropped":
      actor = "knowledge resident";
      waitingSince = item.since;
      recommendation = "None: the owner writes a rule again in the app if it still holds";
      break;
    case "instruction_capture_blocked":
      actor = "knowledge resident";
      waitingSince = item.since;
      recommendation = "Assess queued owner turns once a convergence delegation is active";
      inspectCommand = "lervo knowledge convergence doctor --json";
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
      ({ actor, waitingSince, recommendation } = gitHookStep(item));
      break;
    case "gh_pr_merge_release_held":
      // ADR-0712: the provider hook refused each merge before it ran; only who tried is shown.
      actor = "provider hook";
      waitingSince = item.since;
      recommendation = "None: merge again once the release is tagged";
      break;
    case "structural_concept_near_bound":
      ({ actor, waitingSince, recommendation } = structuralConceptStep(item));
      break;
    case "git_index_lock_stale":
    case "agent_memory_unattributed":
    case "workspace_worktree_foreign":
    case "cli_resident_stale":
      ({ actor, consequence, waitingSince, recommendation, inspectCommand } = ownerStep(item));
      break;
    // ADR-0561: continuity renews within the installed policy limits; held continuity is Lervo debt.
    case "knowledge_convergence_continuity":
      actor = "knowledge resident";
      waitingSince = item.observedAt;
      ({ consequence, recommendation } = continuityAttribution(item.state, consequence));
      inspectCommand = "lervo knowledge convergence doctor --json";
      break;
    // ADR-0561: the resident retries ownership coordination; only a credential is the owner's.
    case "knowledge_convergence_owner": {
      const credential = HUB_CREDENTIAL_RECOVERY[item.failureCode ?? ""];
      actor = "knowledge resident";
      waitingSince = item.observedAt;
      consequence = credential === undefined ? null : "credentials";
      recommendation = credential ?? "Retry ownership coordination on the next cycle";
      inspectCommand = "lervo knowledge convergence owner status";
      break;
    }
    case "knowledge_publication":
      ({ actor, consequence, waitingSince, recommendation, inspectCommand } =
        knowledgePublicationStep(item, recommendation));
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
    actionOwner: requiresUserAction ? "user" : actor.includes("reviewer") ? "reviewer" : "agent",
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

/** Where a Git hook did not run: nothing waits on the owner, and the provider hook holds agents. */
function gitHookStep(
  item: Extract<
    OperatingAttentionItemV1,
    { kind: "git_hook_skipped_user_owned" | "git_push_verify_skipped" }
  >,
) {
  // ADR-0704: the provider hook refused each push before it ran; only who tried is shown.
  if (item.kind === "git_push_verify_skipped")
    return {
      actor: "provider hook",
      waitingSince: item.since,
      recommendation: "None: push again without skipping Git's hooks",
    };
  // ADR-0687: the user's hook stays; Lervo relies on the provider hook there and records the gap.
  return {
    actor: "repository upgrade",
    waitingSince: null,
    recommendation: `Leave ${item.path} as it is; a person's ${item.hook === "pre-commit" ? "commits" : "pushes"} there stay unrecorded, and the provider hook still holds an agent session's`,
  };
}

/**
 * The owner's own step for an item Lervo must not resolve itself: Lervo never deletes the owner's
 * file or stops the owner's process.
 */
function ownerStep(
  item: Extract<
    OperatingAttentionItemV1,
    {
      kind:
        | "git_index_lock_stale"
        | "agent_memory_unattributed"
        | "workspace_worktree_foreign"
        | "cli_resident_stale";
    }
  >,
) {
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

/** ADR-0656: Hub coordinates this host cannot use without a credential are a credential notice. */
function continuityAttribution(
  state: string,
  consequence: string | null,
): { consequence: string | null; recommendation: string } {
  return state === "credentials_missing"
    ? {
        consequence: "credentials",
        recommendation: "Issue this project its own Hub credential, or keep it standalone",
      }
    : { consequence, recommendation: "Restore continuity within the installed policy limits" };
}

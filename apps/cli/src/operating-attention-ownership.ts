import type {
  OperatingAttentionItemV1,
  RepositoryHealthAttentionV1,
} from "@lervo/application-contract";

import { CLI_RESIDENT_LABEL } from "./cli-resident-attention.js";

const ATTENTION = "lervo application attention --json";

/** The owner's notice-only recovery for each Hub credential Lervo cannot create itself. */
const HUB_CREDENTIAL_RECOVERY: Readonly<Record<string, string>> = {
  hub_forbidden:
    "Grant bounded workspace.read and workspace.coordinate for the configured Hub scope",
  hub_unauthorized: "Replace the rejected Hub token for the configured project and destination",
  token_file_unreadable: "Restore owner-only access to the configured Hub token file",
};

/** Authority comes from structured state, never from words such as 'review' in an instruction. */
/** ADR-0687: stored proposals and their gate are the knowledge store's own work, never the owner's. */
function proposalStep(item: { kind: string; since: string }) {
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
      actor = "resident freshness cycle";
      waitingSince = item.createdAt ?? null;
      recommendation = "Retry the cross-check and apply what it agrees";
      inspectCommand = `lervo knowledge freshness review ${item.candidateId}`;
      break;
    case "document_freshness_applied":
      actor = "resident freshness cycle";
      inspectCommand = "lervo knowledge freshness status";
      break;
    case "document_freshness_blocked":
      actor = "resident freshness cycle";
      waitingSince = item.since;
      recommendation = `Retry with backoff at ${item.retryAt}`;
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
      ({ actor, waitingSince, recommendation, inspectCommand } = proposalStep(item));
      break;
    // ADR-0687: the user's hook stays; Lervo relies on the provider hook there and records the gap.
    case "git_hook_skipped_user_owned":
      actor = "repository upgrade";
      recommendation = `Leave ${item.path} as it is; a person's ${item.hook === "pre-commit" ? "commits" : "pushes"} there stay unrecorded, and the provider hook still holds an agent session's`;
      break;
    case "git_index_lock_stale":
    case "room_routing_unreadable":
    case "commitment_gate_unchecked":
    case "commitment_wake_unrecorded":
    case "commitment_delivery_failed":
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
      actor = "knowledge publisher";
      waitingSince = item.firstObservedAt;
      inspectCommand = "lervo knowledge convergence owner status";
      // A forge failure classed `auth` needs the owner's gh login; Lervo cannot repair credentials.
      if (/^gh \S+ exit \S+ auth$/u.test(item.detail ?? "")) {
        consequence = "credentials";
        recommendation = "Log gh in with an account that can push and merge this repository";
      }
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

const CLEANUP_RECOVERY: Readonly<Record<string, string>> = {
  gh_missing: "Install gh and sign in with gh auth login to judge conversations by pull requests",
  gh_failed: "Judge by the default branch alone and retry gh on the next sweep",
  sweep_failed: "Retry the conversation sweep on the next sweep",
  sweep_interrupted: "Continue on the next sweep; lervo workspace sweep acknowledge clears this",
  older_rules: "Skip sweeps until the older resident restarts on the installed version",
  report_unreadable: "Move conversation-cleanup.json aside, keeping its restore commands",
};

/** ADR-0695: who acts on the conversation sweep's items, and what they do. */
function conversationCleanupStep(
  item: Extract<
    OperatingAttentionItemV1,
    {
      kind:
        "conversations_cleaned" | "conversations_unrecoverable" | "conversation_cleanup_degraded";
    }
  >,
) {
  const actor = "conversation sweep";
  if (item.kind === "conversations_cleaned")
    return {
      actor,
      consequence: null,
      waitingSince: item.since,
      recommendation: `Mention the ${item.count} removed conversations in the turn report; lervo workspace sweep acknowledge marks them seen`,
    };
  if (item.kind === "conversations_unrecoverable")
    return {
      actor,
      consequence: null,
      waitingSince: item.since,
      recommendation: `Keep ${item.path} (${item.reason}); Lervo never removes it`,
    };
  return {
    actor,
    consequence:
      item.cause === "gh_missing"
        ? "credentials"
        : item.cause === "report_unreadable"
          ? "owner_host_file"
          : null,
    waitingSince: item.since,
    recommendation: CLEANUP_RECOVERY[item.cause] ?? "Retry on the next sweep",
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
        | "room_routing_unreadable"
        | "commitment_gate_unchecked"
        | "commitment_wake_unrecorded"
        | "commitment_delivery_failed"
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
  // ADR-0696: the hosted launch records are the owner's host file; Lervo never rewrites them.
  if (item.kind === "commitment_gate_unchecked")
    return {
      actor: "owner",
      consequence: "owner_host_file",
      waitingSince: item.since,
      recommendation: "Make the hosted launch records readable again",
      inspectCommand: ATTENTION,
    };
  // ADR-0696: the event store and Lervo state are the owner's; the resident tries the wake again.
  if (item.kind === "commitment_wake_unrecorded")
    return {
      actor: "owner",
      consequence: "owner_host_file",
      waitingSince: item.since,
      recommendation: "Make the repository's event store and Lervo state readable and writable",
      inspectCommand: ATTENTION,
    };
  // ADR-0696: no session of the agent took the wake; opening its conversation gives it one.
  if (item.kind === "commitment_delivery_failed")
    return {
      actor: "owner",
      consequence: "owner_process",
      waitingSince: item.since,
      recommendation: "Open the agent's conversation, or message the agent there",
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
  if (item.kind === "room_routing_unreadable")
    return {
      // The file set aside is the only record of what the room lost, so only the owner removes it.
      actor: "owner",
      consequence: "owner_host_file",
      waitingSince: item.since,
      recommendation: `Remove ${item.path} once you have looked`,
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

import type {
  OperatingAttentionItemV1,
  OperatingAttentionReportV1,
} from "@lervo/application-contract";
import { OWNER_RULE_JUDGMENT_ERROR_SUMMARY } from "@lervo/repository-knowledge";

import { hookDeliverySummary } from "./hook-delivery-attention.js";
import { linkedWorktreeHookSummary } from "./linked-worktree-hook-attention.js";
import { capContextBytes, MAXIMUM_TERMINAL_ATTENTION_BYTES } from "./terminal-context-budget.js";
import { formatRepositoryHealth } from "./repository-health-format.js";
import { sessionBlockSummary } from "./session-block-attention.js";
import {
  ownerRuleSendBackSummary,
  uncountedSendBackSummary,
} from "./owner-rule-send-back-summary.js";
import { ownerRuleUnenforcedSummary } from "./owner-rule-enforcement-attention.js";
import { denialEffectSummary } from "./denial-effect-attention.js";
import { knowledgeCycleSlotSummary } from "./knowledge-cycle-slot.js";
import { launchRecordsRestoreText } from "./launch-records-attention.js";
import { ownerTurnsTooLongDescription } from "./long-owner-turns-attention.js";
import { turnAgentName } from "./turn-judgment-wording.js";
import { ownerTurnsUnreadDescription } from "./unread-owner-turns-attention.js";
import { captureSourceDescription } from "./capture-source-attention.js";

type AttentionKind = OperatingAttentionItemV1["kind"];
type AttentionOf<K extends AttentionKind> = Extract<OperatingAttentionItemV1, { kind: K }>;

/**
 * One line of detail per attention kind. The record is keyed by every kind, so a new kind fails
 * to compile until it says how it reads, instead of falling through to another kind's fields.
 */
const DESCRIBE: { [K in AttentionKind]: (item: AttentionOf<K>) => string } = {
  workstream_decision: (item) => item.question,
  workstream_approval: (item) => item.summary,
  workstream_blocker: (item) => item.summary,
  canonicalization_review: (item) =>
    `${item.state} · sources ${item.sourcePaths.length} · outcome ${item.outcomeKind ?? "legacy_metadata_only"} · targets ${(item.proposedTargetPaths.length > 0 ? item.proposedTargetPaths : item.recommendedRoots).join(",")}`,
  knowledge_lifecycle: (item) =>
    `${item.issueCode}${item.detail === null ? "" : ` · ${item.detail}`}`,
  repository_replica_divergence: (item) =>
    `replica ${item.replicaId} · ${item.reason} · paths ${item.conflictPathCount}${item.conflictPaths.length === 0 ? "" : ` (${item.conflictPaths.join(",")})`}`,
  document_freshness_candidate: (item) =>
    `${item.state} · ${item.documentPath} · ${item.priorityClass} · ${item.changeClasses.join(",")} · hunks ${item.hunkCount} · ${item.heldReason}`,
  document_freshness_applied: (item) =>
    `${item.state} · ${item.documentPath} · ${item.approvalSource}${item.commitHash === null ? "" : ` · commit ${item.commitHash.slice(0, 12)}`}`,
  document_freshness_blocked: (item) =>
    `${item.state} · ${item.reasonCode}${item.documentPath === null ? "" : ` · ${item.documentPath}`} · attempts ${item.attempts} · since ${item.since} · retry ${item.retryAt}`,
  durable_instruction_candidate: (item) =>
    `${item.captureSource} · ${item.title} · ${item.targetPath}`,
  captured_decision: (item) =>
    `${item.captureSource} · ${item.title} · captured ${item.capturedAt}`,
  cited_section_diverged: (item) =>
    `${item.ruleId} · ${item.sections.map((section) => `${section.path} — ${section.heading}`).join(", ")} · since ${item.divergedAt}`,
  terminal_texts_unread: (item) => `${item.count} read for no rule · since ${item.since}`,
  owner_words_dropped: (item) => `${item.count} given up for rules · since ${item.since}`,
  owner_turns_too_long: ownerTurnsTooLongDescription,
  owner_turns_unread: ownerTurnsUnreadDescription,
  instruction_capture_source_unreadable: captureSourceDescription,
  instruction_capture_blocked: (item) =>
    `${item.reasonCode} · queued ${item.queuedCount} · since ${item.since}`,
  held_effect: (item) =>
    `${item.effect} · ${item.subject} · ${item.reasonCode} · attempts ${item.attempts} · since ${item.since}`,
  knowledge_proposal_aged: (item) => `${item.count} unapplied · since ${item.since}`,
  knowledge_links_proposed: (item) =>
    `${item.documents.length} document(s) · plan ${item.planId} · since ${item.since}`,
  knowledge_proposal_unchecked: (item) =>
    `${item.reasonCode} · ${item.count} unfinished · since ${item.since}`,
  git_index_lock_stale: (item) =>
    `${item.path} · empty · ${Math.floor(item.ageSeconds / 60)} minutes old · since ${item.since}`,
  knowledge_save_kept: (item) =>
    `${item.savedPath} · older save at ${item.path} · since ${item.since}`,
  agent_memory_unattributed: (item) =>
    `${item.reason} · ${item.captures} not captured · ${item.deliveries} not delivered · from ${item.firstAt} · ${item.recoveredAt === null ? `latest ${item.since}` : `recovered ${item.recoveredAt}`}`,
  agent_memory_step_failed: (item) =>
    `${item.step} · ${item.code} · failed ${item.failures} time${item.failures === 1 ? "" : "s"} · from ${item.firstAt} · latest ${item.since}`,
  knowledge_observer_failed: (item) =>
    `${item.step} · ${item.code} · failed ${item.failures} time${item.failures === 1 ? "" : "s"} · from ${item.firstAt} · latest ${item.since}`,
  turn_settlement_failed: (item) =>
    `${item.step} · ${item.code} · failed ${item.failures} time${item.failures === 1 ? "" : "s"} · from ${item.firstAt} · latest ${item.since}`,
  knowledge_lifecycle_recording_failed: (item) =>
    `${item.step} · ${item.code} · failed ${item.failures} time${item.failures === 1 ? "" : "s"} · from ${item.firstAt} · latest ${item.since}`,
  owner_turn_step_failed: (item) =>
    `${item.step} · ${item.code} · failed ${item.failures} time${item.failures === 1 ? "" : "s"} · from ${item.firstAt} · latest ${item.since}`,
  private_records_set_aside: (item) =>
    `${item.count} kept aside · ${item.records.map((record) => `${record.path} (${record.reason})`).join(", ")} · since ${item.since}`,
  turn_left_unchecked: (item) =>
    `${item.path} · ${item.code} · not kept for later: ${item.unrecorded} · since ${item.since}`,
  unchecked_turns_unreadable: (item) => `${item.path} · unchecked turns unknown`,
  detached_run_record_unreadable: (item) =>
    `${item.worker} · ${item.path} · ${item.reason} · failures unknown`,
  workspace_worktree_foreign: (item) =>
    `${item.path} · not a worktree of the repository · ${item.workspaceId}`,
  git_hook_skipped_user_owned: (item) =>
    `${item.hook} · ${item.reason} · ${item.path} · a person's ${item.hook === "pre-commit" ? "commits" : "pushes"} go unrecorded`,
  linked_worktree_hooks_outdated: linkedWorktreeHookSummary,
  structural_concept_near_bound: (item) =>
    `${item.conceptId}${item.documentPath === null ? "" : ` · ${item.documentPath}`} · ${item.bytes} of ${item.boundBytes} bytes · written and read until the bound`,
  repository_rule_set_missed: (item) =>
    `${item.count} missed · ${Object.entries(item.reasons)
      .map(([reason, count]) => `${reason} ${count}`)
      .join(", ")} · since ${item.firstAt}`,
  hook_delivery_unfinished: hookDeliverySummary,
  session_block_large: sessionBlockSummary,
  session_block_unsupported: sessionBlockSummary,
  session_block_unchecked: sessionBlockSummary,
  conversation_language_mismatch: (item) =>
    `${item.reason} · policy ${item.policyLanguage ?? "none"} · ${item.rules.length === 0 ? "no placed rule fixes a language" : item.rules.map((rule) => `${rule.ruleId} ${rule.language}`).join(", ")}`,
  owner_rule_violated: (item) =>
    `${turnAgentName(item.agentId)} · ${item.ruleId} · ${item.count} in the last day · newest ${item.newestAt} · ${ownerRuleSendBackSummary(item)} · ${OWNER_RULE_JUDGMENT_ERROR_SUMMARY}`,
  turn_judgments_unreadable: (item) => `${item.path} · ${item.reason}`,
  owner_rule_repeated: (item) =>
    `${item.agentId} · ${item.ruleId} · ${item.count} turns in the last day · since ${item.firstAt} · newest ${item.newestAt} · ${OWNER_RULE_JUDGMENT_ERROR_SUMMARY}`,
  rule_compliance_unchecked: (item) =>
    `${item.unchecked} unchecked${
      Object.keys(item.reasons).length === 0
        ? ""
        : ` (${Object.entries(item.reasons)
            .map(([reason, count]) => `${reason} ${count}`)
            .join(", ")})`
    } · ${item.unjudged} unjudged · ${item.unrecorded} unrecorded${
      item.correctionsUnchecked === 0
        ? ""
        : ` · ${item.correctionsUnchecked} sent back, correction not judged (${item.corrections
            .map((correction) => `${turnAgentName(correction.agentId)} ${correction.reason}`)
            .join(", ")})`
    }${
      item.laterWordsUnchecked === 0
        ? ""
        : ` · ${item.laterWordsUnchecked} held by another check, later words not judged (${item.laterWords
            .map((turn) => `${turnAgentName(turn.agentId)} ${turn.reason}`)
            .join(", ")})`
    }${uncountedSendBackSummary(item)}${item.oldestUncheckedAt === null ? "" : ` · oldest unchecked ${item.oldestUncheckedAt}`} · since ${item.oldestAt}`,
  owner_rule_unenforced: ownerRuleUnenforcedSummary,
  owner_rule_denial_missed: denialEffectSummary,
  denial_effects_unaudited: denialEffectSummary,
  every_reply_rules_large: (item) =>
    `${item.characters} of ${item.threshold} characters · ${item.rules} rules · largest ${item.largest.map((rule) => `${rule.ruleId} ${rule.characters}`).join(", ")} · ${item.unplaced} unplaced`,
  git_push_verify_skipped: (item) =>
    `${item.count} refused · ${[...item.agentIds, ...(item.unattributed === 0 ? [] : [`${item.unattributed} unattributed`])].join(", ")} · since ${item.firstAt}`,
  heavy_check_queue: (item) =>
    `${item.holding} of ${item.cap} held · ${item.waiting} waiting · last hour ${item.lastHourWaited} waited, longest ${Math.round(item.lastHourLongestWaitMs / 1000)}s, ${item.lastHourGaveUp} gave up · since ${item.since}`,
  knowledge_cycle_slot: knowledgeCycleSlotSummary,
  knowledge_cycle_slot_unreadable: (item) => `${item.code} · holder unknown`,
  cli_resident_stale: (item) =>
    `${item.resident} · pid ${item.processId} · runs ${item.runningVersion} · installed ${item.installedVersion} · ${Math.floor(item.ageSeconds / 60)} minutes old · since ${item.since}`,
  knowledge_convergence_owner: (item) =>
    `${item.role} · ${item.reason}${item.failureCode === null ? "" : ` · ${item.failureCode}${item.httpStatus === null ? "" : ` HTTP ${item.httpStatus}`}`}${item.holderLabel === null ? "" : ` · holder ${item.holderLabel}`}`,
  knowledge_publication: (item) =>
    `${item.failureCode}${item.detail === null ? "" : ` · ${item.detail}`} · occurrences ${item.occurrences}${item.pullRequestUrl === null ? "" : ` · ${item.pullRequestUrl}`}`,
  conversations_cleaned: (item) =>
    [
      ...(item.count === 0 ? [] : [`${item.count} closed`]),
      ...(item.insideWorktrees === undefined
        ? []
        : [`${item.insideWorktrees} worktrees inside places closed`]),
      ...(item.prunedBranches === undefined ? [] : [`${item.prunedBranches} branches deleted`]),
      `since ${item.since}`,
      ...(item.titles.length === 0 ? [] : [item.titles.join(", ")]),
    ].join(" · "),
  conversations_unrecoverable: (item) =>
    `${item.path} · ${item.closed ? "left" : "open"} · ${item.reason} · since ${item.since}`,
  conversation_cleanup_degraded: (item) => `${item.cause} · since ${item.since}`,
  launch_records_set_aside: (item) =>
    item.files === null
      ? "kept files unknown: their folder could not be listed"
      : item.files
          .map((file) => `${launchRecordsRestoreText(file)} · ${file.path} · ${file.setAsideAt}`)
          .join(" · "),
  work_for_owner: (item) =>
    `${item.reason}${item.code === null ? "" : ` ${item.code}`} · ${item.title}${askedOf(item.question)} · ${item.agentId} in ${item.workspaceId} · since ${item.since}`,
  work_records_unmoved: (item) =>
    `${item.code}${item.waiting === null ? "" : ` · ${item.waiting} waiting`} · since ${item.since}`,
  turns_wait_for_memory: (item) =>
    item.turns === null
      ? "waiting turns unknown"
      : [
          item.reason ?? "unknown reason",
          `memory ${item.level} at ${item.readAt ?? "an unknown time"}`,
          ...item.turns.map(
            ({ workItemId, title, agentId, workspaceId }) =>
              `${title ?? workItemId} (${agentId} in ${workspaceId})`,
          ),
          `since ${item.since ?? "an unknown time"}`,
        ].join(" · "),
  work_records_unavailable: (item) => `${item.path} · ${item.reason} ${item.code}`,
  work_ledger_fold_unkept: (item) =>
    [
      item.path,
      item.reason,
      ...(item.code === null ? [] : [item.code]),
      ...(item.bytes === null ? [] : [`${item.bytes} bytes`]),
      ...(item.seq === null ? [] : [`at event ${item.seq}`]),
    ].join(" · "),
  knowledge_stop_unshown: (item) =>
    `${item.since} to ${item.until} · ${Math.round(item.durationMilliseconds / 60_000)} minutes · never shown`,
  knowledge_stop_unshown_unreadable: (item) =>
    `${item.path} · ${item.reason} · unshown stops unknown`,
  knowledge_convergence_continuity: (item) =>
    `${item.severity} · ${item.findingCode}${item.detail === null ? "" : ` · ${item.detail}`}`,
};

/** What a question asks, on the item's one line; unknown is said, never left out. */
function askedOf(question: AttentionOf<"work_for_owner">["question"]): string {
  if (question === null) return "";
  if (question.words === null) return " · asks: unknown, its words were not kept on this host";
  return ` · asks: ${question.words.trim().replaceAll(/\s+/gu, " ")}`;
}

function describe<K extends AttentionKind>(item: AttentionOf<K>): string {
  return (DESCRIBE[item.kind] as (value: AttentionOf<K>) => string)(item);
}

export function formatOperatingAttention(report: OperatingAttentionReportV1): string {
  return [
    `Lervo operating attention: ${report.status}`,
    `report: ${report.reportDigest}`,
    `items: ${report.summary.totalCount} · omitted ${report.summary.truncatedCount} · blocking ${report.summary.blockingCount} · user ${report.summary.userActionCount} · stale ${report.summary.staleCount}`,
    `coverage: workstream ${report.coverage.workstream} · canonicalization ${report.coverage.canonicalization} · knowledge ${report.coverage.knowledgeLifecycle}${report.coverage.documentFreshness === undefined ? "" : ` · freshness ${report.coverage.documentFreshness}`}`,
    ...(report.health ? [formatRepositoryHealth(report.health, new Date(report.observedAt))] : []),
    ...report.items.map(
      (item) =>
        `  ${item.kind} ${item.itemId} · owner ${item.attribution?.actor ?? item.actionOwner} · ${describe(item)}\n    ${item.instruction}`,
    ),
    ...report.limitations.map((limitation) => `  limitation: ${limitation}`),
    "",
  ].join("\n");
}

const WORKSTREAM_KINDS: ReadonlySet<OperatingAttentionItemV1["kind"]> = new Set([
  "workstream_decision",
  "workstream_approval",
  "workstream_blocker",
]);

export function isStaleWorkstreamItem(item: OperatingAttentionItemV1): boolean {
  return WORKSTREAM_KINDS.has(item.kind) && item.state === "stale";
}

export function staleWorkstreamCountLine(count: number): string[] {
  return count === 0
    ? []
    : [`${count} stale workstream items need re-verification: \`lervo workstream current\`.`];
}

/**
 * Retrieval-mode attention context. Stale workstream items are excluded and only counted; the
 * same-turn presentation directive appears only when a listed item is current, user-owned,
 * blocking, and requires user action. The whole section is capped at a fixed byte budget.
 */
export function formatTerminalAttentionContext(report: OperatingAttentionReportV1): string {
  const maximumItems = 12;
  const current = report.items.filter((item) => !isStaleWorkstreamItem(item));
  const staleWorkstreamCount = report.items.length - current.length;
  const selected = current.slice(0, maximumItems);
  return capContextBytes(
    [
      `Repository attention: ${report.status}; digest: ${report.reportDigest}; items: ${report.summary.totalCount}; omitted: ${report.summary.truncatedCount}; blocking: ${report.summary.blockingCount}; requiresUserAction: ${report.summary.userActionCount}; stale: ${report.summary.staleCount}; canonicalizationCoverage: ${report.coverage.canonicalization}; lifecycleCoverage: ${report.coverage.knowledgeLifecycle}.`,
      ...selected.map(
        (item) =>
          `- ${item.kind}:${item.itemId}; owner=${item.actionOwner}; requiresUserAction=${item.requiresUserAction}; blocking=${item.blocking}; ${describe(item)}`,
      ),
      ...(current.length > maximumItems
        ? [
            `- ${current.length - maximumItems} additional items remain in \`lervo application attention --json\`.`,
          ]
        : []),
      ...staleWorkstreamCountLine(staleWorkstreamCount),
      [
        "Before claiming completion, resolve current agent-owned items that fall within this task.",
        // ADR-0561: nothing waits for the owner; a missing credential is reported as a notice.
        "Never ask the owner to approve, review, or decide an item: cross-check it, make it reversible, apply it, and report it; mention a missing credential as a notice.",
        "Do not ask the user to run Lervo bookkeeping, and do not treat this prepared projection as receipt or acknowledgment.",
      ].join(" "),
    ].join("\n"),
    MAXIMUM_TERMINAL_ATTENTION_BYTES,
  );
}

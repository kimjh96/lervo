import type { OperatingAttentionItemV1 } from "@lervo/application-contract";
import { describe, expect, it } from "vitest";
import { formatOperatingAttention } from "../src/operating-attention-format.js";
import { attributeOperatingAttention } from "../src/operating-attention-ownership.js";
import {
  ownerTurnsUnreadItem,
  UNREAD_COUNT_UNREADABLE,
} from "../src/unread-owner-turns-attention.js";
import { healthNow } from "./repository-health-fixture.js";

const base = {
  schemaVersion: 1 as const,
  actionOwner: "user" as const,
  requiresUserAction: true,
  blocking: false,
  instruction: "Tell the owner to review this upkeep.",
};

describe("attention authority at consequential effects", () => {
  const items = {
    workstream_approval: {
      ...base,
      kind: "workstream_approval",
      state: "lervo_debt",
      itemId: "approval",
      approvalId: "approval",
      approvalKind: "deployment",
      consequence: "deployment",
      summary: "Deploy",
      bindingHash: `sha256:${"a".repeat(64)}`,
    },
    workstream_decision: {
      ...base,
      kind: "workstream_decision",
      state: "pending",
      itemId: "decision",
      decisionId: "decision",
      consequence: "unclassified",
      question: "Review?",
      choices: [],
      recommendedChoiceId: null,
    },
    workstream_blocker: {
      ...base,
      kind: "workstream_blocker",
      state: "blocked",
      itemId: "blocker",
      blockerIndex: 0,
      summary: "Blocked",
    },
    canonicalization_review: {
      ...base,
      kind: "canonicalization_review",
      state: "pending",
      itemId: "canon",
      candidateId: "canon",
      candidateHash: `sha256:${"a".repeat(64)}`,
      sourcePaths: [],
      responsibilities: [],
      recommendedRoots: [],
      outcomeKind: null,
      proposedTargetPaths: [],
      hasProposedContent: false,
      createdAt: healthNow.toISOString(),
    },
    knowledge_lifecycle: {
      ...base,
      kind: "knowledge_lifecycle",
      state: "action_required",
      itemId: "lifecycle",
      issueCode: "review_required",
      detail: null,
    },
    repository_replica_divergence: {
      ...base,
      kind: "repository_replica_divergence",
      state: "lervo_debt",
      itemId: "replica",
      replicaId: "replica",
      divergenceId: "divergence",
      reason: "conflicting_paths",
      conflictPathCount: 1,
      conflictPaths: ["README.md"],
      openedAt: healthNow.toISOString(),
    },
    document_freshness_candidate: {
      ...base,
      kind: "document_freshness_candidate",
      state: "lervo_debt",
      itemId: "freshness",
      candidateId: "freshness",
      documentPath: "README.md",
      priorityClass: "canonical",
      changeClasses: ["statement"],
      hunkCount: 1,
      heldReason: "cross_check_response_invalid",
      retryAt: null,
    },
    document_freshness_applied: {
      ...base,
      kind: "document_freshness_applied",
      state: "applied",
      itemId: "applied",
      candidateId: "applied",
      documentPath: "README.md",
      approvalSource: "lervo_managed",
      commitHash: null,
      revertInstruction: "revert",
    },
    document_freshness_blocked: {
      ...base,
      kind: "document_freshness_blocked",
      state: "lervo_debt",
      itemId: "blocked",
      reasonCode: "zero_success_window",
      documentPath: null,
      attempts: 5,
      since: "2026-10-30T02:00:00.000Z",
      retryAt: "2026-10-30T03:00:00.000Z",
    },
    durable_instruction_candidate: {
      ...base,
      kind: "durable_instruction_candidate",
      state: "pending_apply",
      itemId: "instruction",
      candidateId: "instruction",
      candidateHash: `sha256:${"a".repeat(64)}`,
      captureSource: "conversation",
      title: "Rule",
      targetPath: "AGENTS.md",
    },
    captured_decision: {
      ...base,
      kind: "captured_decision",
      state: "lervo_debt",
      heldKind: "decision",
      itemId: "capture",
      captureId: "capture",
      captureSource: "conversation",
      title: "Settled",
      capturedAt: healthNow.toISOString(),
    },
    cited_section_diverged: {
      ...base,
      kind: "cited_section_diverged",
      state: "lervo_debt",
      itemId: "cited_section_diverged_rule_0123456789abcdef01234567",
      ruleId: "rule_0123456789abcdef01234567",
      title: "Follow the code convention",
      sections: [
        {
          path: "docs/foundation/code-convention.md",
          heading: "Module split",
          reasonIds: ["cited_section_obligation_added"],
        },
      ],
      divergedAt: healthNow.toISOString(),
    },
    instruction_capture_blocked: {
      ...base,
      kind: "instruction_capture_blocked",
      state: "lervo_debt",
      itemId: "capture_blocked",
      reasonCode: "knowledge_authority_unavailable",
      queuedCount: 1,
      since: healthNow.toISOString(),
    },
    held_effect: {
      ...base,
      kind: "held_effect",
      state: "lervo_debt",
      itemId: "held",
      effect: "capability_install",
      subject: "tools/local-mcp@1.0.0",
      reasonCode: "stronger_check_disagreement",
      attempts: 1,
      since: healthNow.toISOString(),
    },
    knowledge_proposal_aged: {
      ...base,
      kind: "knowledge_proposal_aged",
      state: "lervo_debt",
      itemId: "knowledge_proposal_aged",
      reasonCode: "knowledge_proposal_aged",
      count: 2,
      since: healthNow.toISOString(),
    },
    knowledge_links_proposed: {
      ...base,
      kind: "knowledge_links_proposed",
      state: "action_required",
      itemId: "knowledge_links_proposed",
      reasonCode: "knowledge_links_proposed",
      planId: "kmp_0123456789abcdef01234567",
      documents: ["docs/rules.md"],
      since: healthNow.toISOString(),
    },
    knowledge_proposal_unchecked: {
      ...base,
      kind: "knowledge_proposal_unchecked",
      state: "lervo_debt",
      itemId: "knowledge_proposal_unchecked",
      reasonCode: "knowledge_store_unreadable",
      count: 1,
      since: healthNow.toISOString(),
    },
    git_index_lock_stale: {
      ...base,
      kind: "git_index_lock_stale",
      state: "action_required",
      itemId: "git_index_lock_stale",
      path: ".git/index.lock",
      ageSeconds: 3600,
      since: healthNow.toISOString(),
    },
    knowledge_save_kept: {
      ...base,
      kind: "knowledge_save_kept",
      state: "action_required",
      itemId: "knowledge_save_kept:.lervo/state/knowledge/kept-save-abc123/docs/guide.md",
      path: ".lervo/state/knowledge/kept-save-abc123/docs/guide.md",
      savedPath: "docs/guide.md",
      since: healthNow.toISOString(),
    },
    work_records_unmoved: {
      ...base,
      kind: "work_records_unmoved",
      state: "lervo_debt",
      itemId: "work_records_unmoved_work_move_failed",
      code: "work_move_failed",
      waiting: 2,
      since: healthNow.toISOString(),
    },
    turns_wait_for_memory: {
      ...base,
      kind: "turns_wait_for_memory",
      state: "lervo_debt",
      itemId: "turns_wait_for_memory",
      reason: "critical",
      level: "critical",
      since: healthNow.toISOString(),
      readAt: healthNow.toISOString(),
      turns: [],
    },
    agent_memory_unattributed: {
      ...base,
      kind: "agent_memory_unattributed",
      state: "action_required",
      itemId: "agent_memory_unattributed",
      reason: "launch_records_unreadable",
      firstAt: healthNow.toISOString(),
      since: healthNow.toISOString(),
      ageSeconds: 60,
      recoveredAt: null,
      captures: 2,
      deliveries: 5,
    },
    agent_memory_step_failed: {
      ...base,
      kind: "agent_memory_step_failed",
      state: "observed",
      itemId: "agent_memory_step_failed:unused",
      step: "unused",
      code: "sessions unreadable",
      firstAt: healthNow.toISOString(),
      since: healthNow.toISOString(),
      ageSeconds: 600,
      failures: 2,
    },
    knowledge_observer_failed: {
      ...base,
      kind: "knowledge_observer_failed",
      state: "observed",
      itemId: "knowledge_observer_failed:observer",
      step: "observer",
      code: "EACCES: unable to open database file",
      firstAt: healthNow.toISOString(),
      since: healthNow.toISOString(),
      ageSeconds: 600,
      failures: 2,
    },
    turn_settlement_failed: {
      ...base,
      kind: "turn_settlement_failed",
      state: "observed",
      itemId: "turn_settlement_failed:worker",
      step: "worker",
      code: "SQLITE_NOTADB: file is not a database",
      firstAt: healthNow.toISOString(),
      since: healthNow.toISOString(),
      ageSeconds: 600,
      failures: 2,
    },
    knowledge_lifecycle_recording_failed: {
      ...base,
      kind: "knowledge_lifecycle_recording_failed",
      state: "observed",
      itemId: "knowledge_lifecycle_recording_failed:recording",
      step: "recording",
      code: "knowledge_source_limit_exceeded",
      firstAt: healthNow.toISOString(),
      since: healthNow.toISOString(),
      ageSeconds: 600,
      failures: 2,
    },
    owner_turn_step_failed: {
      ...base,
      kind: "owner_turn_step_failed",
      state: "observed",
      itemId: "owner_turn_step_failed:rule_scope",
      step: "rule_scope",
      code: "private_record_too_large",
      firstAt: healthNow.toISOString(),
      since: healthNow.toISOString(),
      ageSeconds: 600,
      failures: 2,
    },
    private_records_set_aside: {
      ...base,
      kind: "private_records_set_aside",
      state: "observed",
      itemId: "private_records_set_aside",
      count: 1,
      records: [
        {
          path: ".lervo/state/knowledge/agent-memory/growth.json",
          keptAt: ".lervo/state/knowledge/set-aside/agent-memory--growth.json.json.1766700000000",
          reason: "json",
          at: healthNow.toISOString(),
        },
      ],
      since: healthNow.toISOString(),
      ageSeconds: 0,
    },
    turn_left_unchecked: {
      ...base,
      kind: "turn_left_unchecked",
      state: "observed",
      itemId: "turn_left_unchecked:0123456789abcdef",
      path: "/work/checkout",
      code: "repository_registry_invalid",
      unrecorded: "turn_check_wait_unrecorded",
      since: healthNow.toISOString(),
    },
    unchecked_turns_unreadable: {
      ...base,
      kind: "unchecked_turns_unreadable",
      state: "observed",
      itemId: "unchecked_turns_unreadable",
      path: ".lervo/state/terminal-integration/unchecked-turns.json",
    },
    instruction_capture_source_unreadable: {
      ...base,
      kind: "instruction_capture_source_unreadable",
      state: "observed",
      itemId: "instruction_capture_source_unreadable:held_owner_rules_unreadable",
      code: "held_owner_rules_unreadable",
      path: ".lervo/state/knowledge/instruction-capture/held-rules",
      cause: "EACCES",
      unreadRecords: null,
    },
    detached_run_record_unreadable: {
      ...base,
      kind: "detached_run_record_unreadable",
      state: "observed",
      itemId: "detached_run_record_unreadable:turn_settlement",
      worker: "turn_settlement",
      path: ".lervo/state/terminal-integration/turn-settlement-failures.json",
      reason: "shape",
    },
    workspace_worktree_foreign: {
      ...base,
      kind: "workspace_worktree_foreign",
      state: "action_required",
      itemId: "workspace_worktree_foreign_wsp_0123456789abcdef01234567",
      path: "/home/owner/lervo/workspaces/app/fix-1a2b3c",
      workspaceId: "wsp_0123456789abcdef01234567",
    },
    git_hook_skipped_user_owned: {
      ...base,
      actionOwner: "unassigned",
      requiresUserAction: false,
      kind: "git_hook_skipped_user_owned",
      state: "observed",
      itemId: "git_hook_skipped_user_owned_pre-commit",
      hook: "pre-commit",
      path: "/home/owner/lervo/app/.git/hooks/pre-commit",
      reason: "user_owned_hook",
    },
    linked_worktree_hooks_outdated: {
      ...base,
      actionOwner: "agent",
      requiresUserAction: false,
      kind: "linked_worktree_hooks_outdated",
      state: "observed",
      itemId: "linked_worktree_hooks_outdated",
      worktrees: [
        {
          path: "/home/owner/lervo/old-work",
          state: "outdated",
          command: "lervo upgrade --apply --root '/home/owner/lervo/old-work'",
        },
      ],
      interrupted: 0,
      outdated: 1,
      unreadable: 0,
    },
    structural_concept_near_bound: {
      ...base,
      actionOwner: "unassigned",
      requiresUserAction: false,
      kind: "structural_concept_near_bound",
      state: "observed",
      itemId: "structural_concept_near_bound_concept_af1498caa261a7030abb2e56",
      conceptId: "concept_af1498caa261a7030abb2e56",
      documentPath: "docs/knowledge/index.md",
      bytes: 800_000,
      boundBytes: 1_048_576,
    },
    git_push_verify_skipped: {
      ...base,
      actionOwner: "agent",
      requiresUserAction: false,
      kind: "git_push_verify_skipped",
      state: "observed",
      itemId: "git_push_verify_skipped",
      count: 2,
      firstAt: healthNow.toISOString(),
      since: healthNow.toISOString(),
      agentIds: ["agt_0123456789abcdef01234567"],
      unattributed: 1,
    },
    conversation_language_mismatch: {
      ...base,
      actionOwner: "agent",
      requiresUserAction: false,
      kind: "conversation_language_mismatch",
      state: "observed",
      itemId: "conversation_language_mismatch",
      reason: "no_rule",
      policyLanguage: "ko",
      rules: [],
    },
    every_reply_rules_large: {
      ...base,
      actionOwner: "agent",
      requiresUserAction: false,
      kind: "every_reply_rules_large",
      state: "observed",
      itemId: "every_reply_rules_large",
      characters: 1200,
      threshold: 1000,
      rules: 2,
      largest: [{ ruleId: "rule_a", characters: 900 }],
      unplaced: 3,
    },
    owner_rule_violated: {
      ...base,
      actionOwner: "agent",
      requiresUserAction: false,
      kind: "owner_rule_violated",
      state: "observed",
      itemId: "owner_rule_violated:agt_a:rule_a",
      agentId: "agt_a",
      ruleId: "rule_a",
      count: 2,
      firstAt: healthNow.toISOString(),
      newestAt: healthNow.toISOString(),
      newestQuote: "Now the diffs.",
      sentBack: 3,
      heldUnnamed: 0,
      putRight: 1,
      brokenAgain: 1,
      notKnown: 1,
      correctionUnchecked: 0,
      atNextCall: {
        sentBack: 2,
        putRight: 0,
        brokenAgain: 1,
        notKnown: 1,
        undelivered: 4,
        ruleEnded: 0,
        covered: 0,
        foundOnlyByLineCheck: 5,
      },
    },
    rule_compliance_unchecked: {
      ...base,
      actionOwner: "agent",
      requiresUserAction: false,
      kind: "rule_compliance_unchecked",
      state: "observed",
      itemId: "rule_compliance_unchecked",
      unchecked: 1,
      unjudged: 0,
      unrecorded: 0,
      reasons: { budget: 1 },
      correctionsUnchecked: 0,
      laterWordsUnchecked: 0,
      laterWords: [],
      corrections: [],
      sendBacksUnattributed: 0,
      sendBackRecordsUnreadable: 0,
      sendBackStoreUnusable: null,
      sendBacksMayBeCut: false,
      oldestAt: healthNow.toISOString(),
      oldestUncheckedAt: healthNow.toISOString(),
    },
    owner_rule_repeated: {
      ...base,
      actionOwner: "user",
      requiresUserAction: false,
      kind: "owner_rule_repeated",
      state: "observed",
      itemId: "owner_rule_repeated:agt_a:rule_a",
      agentId: "agt_a",
      ruleId: "rule_a",
      count: 3,
      firstAt: healthNow.toISOString(),
      newestAt: healthNow.toISOString(),
      newestQuote: "Merging.",
    },
    turn_judgments_unreadable: {
      ...base,
      actionOwner: "user",
      requiresUserAction: true,
      kind: "turn_judgments_unreadable",
      state: "action_required",
      itemId: "turn_judgments_unreadable",
      path: ".lervo/state/knowledge/turn-judgments.json",
      reason: "json",
    },
    owner_rule_unenforced: {
      ...base,
      actionOwner: "user",
      requiresUserAction: false,
      kind: "owner_rule_unenforced",
      state: "observed",
      itemId: "owner_rule_unenforced",
      rules: [
        {
          ruleId: "rule_a",
          title: "A product rule",
          reason: "review_only",
          noMechanism: ["ci"],
          uncoveredActions: [],
        },
      ],
      unreadableStore: null,
    },
    owner_rule_denial_missed: {
      ...base,
      actionOwner: "agent",
      kind: "owner_rule_denial_missed",
      state: "observed",
      itemId: "owner_rule_denial_missed:sha256:s:rule_a",
      agentId: "agt_a",
      sessionDigest: "sha256:s",
      provider: "claude",
      ruleId: "rule_a",
      title: "A product rule",
      check: "deny github_review",
      count: 1,
      firstAt: healthNow.toISOString(),
      firstEffect: "posted https://github.com/o/r/pull/1#issuecomment-2",
    },
    denial_effects_unaudited: {
      ...base,
      actionOwner: "user",
      requiresUserAction: false,
      kind: "denial_effects_unaudited",
      state: "observed",
      itemId: "denial_effects_unaudited",
      provider: 1,
      transcript: 0,
      tail: 0,
      paths: 0,
      unattributed: 0,
      since: healthNow.toISOString(),
      unreadableRecord: null,
    },
    repository_rule_set_missed: {
      ...base,
      actionOwner: "agent",
      requiresUserAction: false,
      kind: "repository_rule_set_missed",
      state: "observed",
      itemId: "repository_rule_set_missed",
      count: 2,
      firstAt: healthNow.toISOString(),
      since: healthNow.toISOString(),
      reasons: { missing: 1, unchecked: 1 },
    },
    hook_delivery_unfinished: {
      ...base,
      actionOwner: "agent",
      requiresUserAction: false,
      kind: "hook_delivery_unfinished",
      state: "observed",
      itemId: "hook_delivery_unfinished",
      count: 2,
      countedFrom: healthNow.toISOString(),
      firstAt: healthNow.toISOString(),
      since: healthNow.toISOString(),
      causes: { "send_back: deadline": 2 },
      untold: 0,
    },
    session_block_large: {
      ...base,
      actionOwner: "agent",
      requiresUserAction: false,
      kind: "session_block_large",
      state: "observed",
      itemId: "session_block_large",
      characters: 9200,
      threshold: 4000,
      rules: 18,
      instructions: 2,
      largestRules: [{ ruleId: "rule_a", characters: 1200 }],
      unplacedRules: 18,
      launchedAt: healthNow.toISOString(),
    },
    session_block_unsupported: {
      ...base,
      actionOwner: "user",
      requiresUserAction: true,
      kind: "session_block_unsupported",
      state: "observed",
      itemId: "session_block_unsupported:claude",
      provider: "claude",
      version: "2.0.9",
      launchedAt: healthNow.toISOString(),
    },
    session_block_unchecked: {
      ...base,
      actionOwner: "agent",
      requiresUserAction: false,
      kind: "session_block_unchecked",
      state: "observed",
      itemId: "session_block_unchecked:claude",
      provider: "claude",
      version: "2.1.330",
      reason: "help_timed_out",
      launchedAt: healthNow.toISOString(),
    },
    terminal_texts_unread: {
      ...base,
      kind: "terminal_texts_unread",
      state: "informational",
      itemId: "terminal_texts_unread",
      count: 3,
      since: healthNow.toISOString(),
    },
    owner_words_dropped: {
      ...base,
      kind: "owner_words_dropped",
      state: "informational",
      itemId: "owner_words_dropped",
      count: 3,
      since: healthNow.toISOString(),
    },
    owner_turns_unread: {
      schemaVersion: 1,
      kind: "owner_turns_unread",
      itemId: "owner_turns_unread",
      state: "informational",
      count: 2,
      since: "2026-12-03T00:00:00.000Z",
      actionOwner: "host resident",
      requiresUserAction: false,
      blocking: false,
      instruction: "Lervo did not read 2 of your messages for rules.",
    },
    owner_turns_too_long: {
      ...base,
      kind: "owner_turns_too_long",
      state: "informational",
      itemId: "owner_turns_too_long",
      unkept: { count: 1, largestBytes: 300 * 1024 },
      unassessed: { count: 2, largestBytes: 20 * 1024 },
      since: healthNow.toISOString(),
    },
    work_for_owner: {
      ...base,
      kind: "work_for_owner",
      state: "action_required",
      itemId: "work_for_owner_pli_0123456789abcdef01234567",
      workItemId: "pli_0123456789abcdef01234567",
      title: "Fix the stop",
      reason: "question",
      code: null,
      question: { words: "Stop it now,\nor after the release?" },
      agentId: "agt_juno",
      workspaceId: "wsp_room",
      since: healthNow.toISOString(),
    },
    work_records_unavailable: {
      ...base,
      kind: "work_records_unavailable",
      state: "lervo_debt",
      itemId: "work_records_unavailable_0123456789abcdef",
      path: "/home/owner/lervo/app",
      reason: "inactive",
      code: "work_inactive",
    },
    work_ledger_fold_unkept: {
      ...base,
      kind: "work_ledger_fold_unkept",
      state: "action_required",
      itemId: "work_ledger_fold_unkept_0123456789abcdef",
      path: "/home/owner/lervo/app",
      reason: "unwritable",
      bytes: null,
      code: "EACCES",
      seq: 40,
    },
    cli_resident_stale: {
      ...base,
      kind: "cli_resident_stale",
      state: "action_required",
      itemId: "cli_resident_stale_82551",
      resident: "application_serve",
      processId: 82551,
      runningVersion: "0.72.0",
      installedVersion: "0.74.0",
      since: healthNow.toISOString(),
      ageSeconds: 3600,
    },
    heavy_check_queue: {
      ...base,
      kind: "heavy_check_queue",
      state: "informational",
      itemId: "heavy_check_queue",
      cap: 3,
      capSource: "auto",
      holding: 3,
      waiting: 2,
      longestCurrentWaitMs: 31_000,
      lastHourWaited: 4,
      lastHourLongestWaitMs: 60_000,
      lastHourGaveUp: 1,
      since: healthNow.toISOString(),
    },
    knowledge_cycle_slot: {
      ...base,
      kind: "knowledge_cycle_slot",
      state: "informational",
      itemId: "knowledge_cycle_slot",
      repository: "holder",
      registryUnreadable: null,
      heldSince: healthNow.toISOString(),
      step: "owner_turns/rule_report",
      stepSince: healthNow.toISOString(),
      waiting: 2,
      waitingSince: healthNow.toISOString(),
      pastBound: false,
    },
    knowledge_cycle_slot_unreadable: {
      ...base,
      kind: "knowledge_cycle_slot_unreadable",
      state: "observed",
      itemId: "knowledge_cycle_slot_unreadable",
      code: "ERR_SQLITE_ERROR",
    },
    knowledge_convergence_owner: {
      ...base,
      kind: "knowledge_convergence_owner",
      state: "lervo_debt",
      itemId: "owner",
      role: "unverifiable",
      reason: "offline",
      failureCode: "hub_unreachable",
      httpStatus: null,
      holderLabel: null,
      observedAt: healthNow.toISOString(),
    },
    knowledge_publication: {
      ...base,
      kind: "knowledge_publication",
      state: "lervo_debt",
      itemId: "knowledge_publication_knowledge_supersession_held",
      failureCode: "knowledge_supersession_held",
      detail: null,
      pullRequestUrl: null,
      occurrences: 1,
      firstObservedAt: healthNow.toISOString(),
    },
    knowledge_convergence_continuity: {
      ...base,
      kind: "knowledge_convergence_continuity",
      state: "observed",
      itemId: "continuity",
      findingCode: "resident_missing",
      severity: "attention",
      detail: null,
      observedAt: healthNow.toISOString(),
    },
    conversations_cleaned: {
      ...base,
      kind: "conversations_cleaned",
      state: "informational",
      itemId: "cleaned",
      count: 2,
      titles: ["Fix the footer", "Rename the role"],
      since: healthNow.toISOString(),
      lastRemovedAt: healthNow.toISOString(),
    },
    conversations_unrecoverable: {
      ...base,
      kind: "conversations_unrecoverable",
      state: "informational",
      itemId: "unrecoverable",
      workspaceId: "wsp_kept",
      path: "/work/kept",
      title: "Keep the env",
      closed: true,
      reason: "ignored_files",
      since: healthNow.toISOString(),
    },
    conversation_cleanup_degraded: {
      ...base,
      kind: "conversation_cleanup_degraded",
      state: "action_required",
      itemId: "degraded",
      cause: "report_unreadable",
      since: healthNow.toISOString(),
      lastSeenAt: healthNow.toISOString(),
    },
    launch_records_set_aside: {
      ...base,
      kind: "launch_records_set_aside",
      state: "informational",
      itemId: "launch_records_set_aside",
      files: [
        {
          path: "/state/hosted-launches.unread-0123456789abcdef.json",
          setAsideAt: healthNow.toISOString(),
          restored: 2,
          maybeLost: 0,
          named: [],
          mayMissMore: true,
        },
      ],
      limit: 8,
      since: healthNow.toISOString(),
    },
    knowledge_stop_unshown: {
      ...base,
      kind: "knowledge_stop_unshown",
      state: "informational",
      itemId: "knowledge_stop_unshown:2026-10-28T00:00:00.000Z",
      since: "2026-10-28T00:00:00.000Z",
      until: "2026-10-29T00:00:00.000Z",
      durationMilliseconds: 86_400_000,
    },
    knowledge_stop_unshown_unreadable: {
      ...base,
      kind: "knowledge_stop_unshown_unreadable",
      state: "observed",
      itemId: "knowledge_stop_unshown_unreadable",
      path: ".lervo/state/knowledge/unshown-stops.json",
      reason: "lock",
    },
  } satisfies Record<OperatingAttentionItemV1["kind"], OperatingAttentionItemV1>;

  /** The report's line for its only item. */
  const lineOf = (item: OperatingAttentionItemV1) =>
    formatOperatingAttention({
      schemaVersion: 1,
      kind: "operating_attention.report",
      projectId: "prj_test",
      workstream: null,
      observedAt: healthNow.toISOString(),
      reportDigest: `sha256:${"d".repeat(64)}`,
      status: "current",
      coverage: {
        workstream: "missing",
        canonicalization: "complete",
        knowledgeLifecycle: "complete",
      },
      summary: {
        totalCount: 1,
        truncatedCount: 0,
        blockingCount: 0,
        userActionCount: 0,
        staleCount: 0,
      },
      items: [item],
      limitations: [],
    })
      .split("\n")
      .find((each) => each.startsWith(`  ${item.kind} `));

  it("says what a question asks on its line, and when that is unknown (pli_eb6c143a)", () => {
    const asks = (question: { words: string | null } | null) =>
      lineOf({ ...items.work_for_owner, question });
    expect(asks({ words: "Stop it now,\nor after the release?" })).toContain(
      " · asks: Stop it now, or after the release? · ",
    );
    expect(asks({ words: null })).toContain(" · asks: unknown, its words were not kept");
    expect(asks(null)).not.toContain("asks:");
  });

  it("says how many of the owner's messages went unread, and when that is unknown", () => {
    const since = "2026-12-03T00:00:00.000Z";
    const counted = ownerTurnsUnreadItem({ count: 2, since, lastAt: since });
    expect(counted.instruction).toMatch(/\b2\b/u);
    expect(lineOf(counted)).toMatch(new RegExp(`\\b2\\b.*${since}`, "u"));
    const unknown = ownerTurnsUnreadItem(UNREAD_COUNT_UNREADABLE);
    expect(unknown.instruction).toContain(UNREAD_COUNT_UNREADABLE);
    expect(unknown.instruction).not.toMatch(/\b\d+\b|null|undefined/u);
    expect(lineOf(unknown)).toContain(UNREAD_COUNT_UNREADABLE);
    expect(lineOf(unknown)).not.toMatch(/\b\d+\b|null|undefined/u);
  });

  it.each(Object.values(items))("describes a $kind item in the report", (item) => {
    const line = lineOf(item);
    expect(line).toMatch(/ · owner [^·]+ · \S/u);
    expect(line).not.toContain("undefined");
    // ADR-0852: the turn the resident has waited longest to judge shows in the line.
    if (item.kind === "rule_compliance_unchecked")
      expect(line).toContain(`oldest unchecked ${healthNow.toISOString()}`);
  });

  it.each([
    ["workstream_approval", "working agent", false],
    ["workstream_decision", "principal proxy", false],
    ["workstream_blocker", "working agent", false],
    ["canonicalization_review", "canonical reviewer", false],
    ["knowledge_lifecycle", "resident", false],
    ["repository_replica_divergence", "replica coordinator", false],
    ["document_freshness_candidate", "resident freshness cycle", false],
    ["document_freshness_applied", "resident freshness cycle", false],
    ["document_freshness_blocked", "resident freshness cycle", false],
    ["durable_instruction_candidate", "knowledge resident", false],
    ["captured_decision", "knowledge resident", false],
    ["instruction_capture_blocked", "knowledge resident", false],
    // ADR-0809: the rule stays in force while the resident restates it from the changed section.
    ["cited_section_diverged", "knowledge resident", false],
    ["held_effect", "capability installer", false],
    // Lervo never deletes a lock in the owner's repository, so removing it is the owner's step.
    ["git_index_lock_stale", "owner", true],
    // Only the person knows which of their two texts they need.
    ["knowledge_save_kept", "owner", true],
    // Each start of the core moves what has not moved yet.
    ["work_records_unmoved", "room resident", false],
    // pli_e350d104: the core starts these turns itself once the computer has memory for them.
    ["turns_wait_for_memory", "room resident", false],
    // No agent is known, so only the owner can look at the launch records.
    ["agent_memory_unattributed", "owner", true],
    // The resident runs a failed memory step again when it is next due; nobody waits on it.
    ["agent_memory_step_failed", "knowledge resident", false],
    // pli_85ab3e21: the next Stop runs the observer again; nobody waits on it.
    ["knowledge_observer_failed", "knowledge observer", false],
    // pli_47954897: the next hook that queues a request runs the settlement again; nobody waits.
    ["turn_settlement_failed", "turn settlement worker", false],
    // pli_42d80b6b: the resident records again after an hour; nobody waits on it.
    ["knowledge_lifecycle_recording_failed", "knowledge resident", false],
    // pli_3f687473: the next cycle runs the step again; nobody waits on it.
    ["owner_turn_step_failed", "knowledge resident", false],
    ["detached_run_record_unreadable", "turn settlement worker", false],
    // The module that lost the record already runs without it; an agent looks at the kept file.
    ["private_records_set_aside", "agent", false],
    // ADR-0981: the session's next checked turn drops it; an agent looks at the changes until then.
    ["turn_left_unchecked", "working agent", false],
    ["unchecked_turns_unreadable", "working agent", false],
    ["instruction_capture_source_unreadable", "working agent", false],
    // The directory may hold an agent's work, so only the owner restores or moves it.
    ["workspace_worktree_foreign", "owner", true],
    // The user's hook stays as it is; the provider hook covers that repository, so nothing waits.
    ["git_hook_skipped_user_owned", "repository upgrade", false],
    // The files belong to that worktree's branch, so an agent runs the command; Lervo never does.
    ["linked_worktree_hooks_outdated", "agent", false],
    // ADR-0704: the provider hook refused each push before it ran, so nothing waits on anyone.
    ["git_push_verify_skipped", "provider hook", false],
    // ADR-0719: each miss delivered the whole set or said so; the next hook rebuilds it.
    ["repository_rule_set_missed", "knowledge hook", false],
    // The next hook looks again for what an earlier one could not finish telling.
    ["hook_delivery_unfinished", "provider hook", false],
    // ADR-0728: agents shorten a long block; only the owner upgrades the provider CLI.
    ["session_block_large", "knowledge derivation", false],
    ["session_block_unsupported", "owner", true],
    // A probe that could not tell asks the owner nothing; the next launch reads the help again.
    ["session_block_unchecked", "hosted launch", false],
    // ADR-0728 and ADR-0729: an agent acts in a reviewed change; nothing waits on the owner.
    ["conversation_language_mismatch", "working agent", false],
    ["every_reply_rules_large", "working agent", false],
    // ADR-0738: the agent keeps the rule; unfinished judgments finish on their own.
    ["owner_rule_violated", "working agent", false],
    ["rule_compliance_unchecked", "working agent", false],
    // ADR-0743: the owner reads which rules no point checks; nothing waits on an answer.
    ["owner_rule_unenforced", "owner", false],
    // ADR-0761: the agent undoes what the hook missed; the owner reads turns not audited.
    ["owner_rule_denial_missed", "working agent", false],
    ["denial_effects_unaudited", "owner", false],
    // ADR-0744: the owner reads a third repeat; nothing waits on an answer.
    ["owner_rule_repeated", "owner", false],
    // ADR-0757: Lervo writes nothing over a record it could not read, so the owner repairs it.
    ["turn_judgments_unreadable", "owner", true],
    // The resident hosts the owner's work, so only the owner chooses when it restarts.
    ["cli_resident_stale", "owner", true],
    // ADR-0717: the slots order heavy checks themselves, so nothing waits on anyone.
    ["heavy_check_queue", "host check slots", false],
    // ADR-0960: the slot passes between residents on its own.
    ["knowledge_cycle_slot", "knowledge resident", false],
    ["knowledge_cycle_slot_unreadable", "knowledge resident", false],
    ["knowledge_convergence_owner", "knowledge resident", false],
    ["knowledge_publication", "knowledge resident", false],
    ["knowledge_convergence_continuity", "knowledge resident", false],
    ["knowledge_stop_unshown", "knowledge resident", false],
    ["knowledge_stop_unshown_unreadable", "knowledge resident", false],
    // ADR-0695: the sweep reports after the fact; a kept conversation is a notice, not a request.
    ["conversations_cleaned", "conversation cleanup", false],
    ["conversations_unrecoverable", "conversation cleanup", false],
    ["conversation_cleanup_degraded", "owner", true],
    // ADR-0869: Lervo reports what it took back; an unlistable folder is tested on its own.
    ["launch_records_set_aside", "hosted launch", false],
    ["terminal_texts_unread", "knowledge resident", false],
    ["owner_words_dropped", "knowledge resident", false],
    ["owner_turns_too_long", "knowledge resident", false],
    ["owner_turns_unread", "knowledge resident", false],
    ["work_for_owner", "owner", true],
    // Lervo upgrades a repository itself.
    ["work_records_unavailable", "room resident", false],
    // The owner's file system refused the fold, so only the owner lets Lervo write there.
    ["work_ledger_fold_unkept", "owner", true],
  ] as const)("classifies %s through structured effects", (kind, actor, requiresUserAction) => {
    expect(attributeOperatingAttention(items[kind], healthNow)).toMatchObject({
      requiresUserAction,
      attribution: { actor, requiresUserAction },
    });
  });

  it("tells what the knowledge resident does with each captured instruction (ADR-0561)", () => {
    const attribution = (item: OperatingAttentionItemV1) =>
      attributeOperatingAttention(item, healthNow).attribution;
    expect(attribution(items.durable_instruction_candidate)).toMatchObject({
      waitingSince: null,
      recommendation: "Apply the stored owner rule in the next cycle",
      inspectCommand: "lervo knowledge instruction status instruction",
    });
    expect(attribution(items.captured_decision)).toMatchObject({
      waitingSince: healthNow.toISOString(),
      recommendation: "Document the owner decision once it can be grounded as a canonical rule",
      inspectCommand: "lervo knowledge instruction capture",
    });
    expect(
      attribution({ ...items.captured_decision, heldKind: "cross_check_disagreement" }),
    ).toMatchObject({
      recommendation: "Keep the rejected rule as debt until the owner states it again",
    });
    expect(attribution(items.cited_section_diverged)).toMatchObject({
      waitingSince: healthNow.toISOString(),
      recommendation: "Restate the rule from the owner's words and the changed sections",
      inspectCommand: "lervo knowledge instruction capture",
    });
    // A restatement the resident could not queue is an agent's to restate through intake.
    expect(
      attribution({
        ...items.cited_section_diverged,
        sections: [
          {
            path: "docs/foundation/code-convention.md",
            heading: "Module split",
            reasonIds: ["cited_section_obligation_added", "restatement_retained_queue_full"],
          },
        ],
      }),
    ).toMatchObject({
      actor: "agent",
      recommendation:
        "Restate the rule through intake from the owner's words and the changed sections, or retire it",
      inspectCommand: "lervo knowledge rules show rule_0123456789abcdef01234567",
    });
    // A restatement held without being stored, or a section that is gone, is an agent's too.
    for (const reasonIds of [
      ["fixture_cross_check", "restatement_held_cross_check_disagreed"],
      ["cited_section_missing"],
    ])
      expect(
        attribution({
          ...items.cited_section_diverged,
          sections: [
            { path: "docs/foundation/code-convention.md", heading: "Module split", reasonIds },
          ],
        }),
      ).toMatchObject({ actor: "agent" });
    expect(attribution(items.instruction_capture_blocked)).toMatchObject({
      waitingSince: healthNow.toISOString(),
      recommendation: "Assess queued owner turns once a convergence delegation is active",
      inspectCommand: "lervo knowledge convergence doctor --json",
    });
  });

  it("gives the owner the unenforced rules to read, asking for nothing (ADR-0743)", () => {
    expect(attributeOperatingAttention(items.owner_rule_unenforced, healthNow)).toMatchObject({
      actionOwner: "user",
      requiresUserAction: false,
      blocking: false,
      attribution: { actor: "owner", consequence: null, requiresUserAction: false },
    });
  });

  it("names only the deleted branches when no conversation closed", () => {
    const branchesOnly = {
      ...items.conversations_cleaned,
      count: 0,
      titles: [],
      prunedBranches: 3,
    } as OperatingAttentionItemV1;
    expect(attributeOperatingAttention(branchesOnly, healthNow)).toMatchObject({
      attribution: {
        recommendation: expect.stringMatching(
          /^Mention the 3 deleted branches in the turn report/u,
        ),
      },
    });
  });

  it("names the worktrees closed inside places beside the deleted branches", () => {
    const both = {
      ...items.conversations_cleaned,
      count: 0,
      titles: [],
      insideWorktrees: 4,
      prunedBranches: 3,
    } as OperatingAttentionItemV1;
    expect(attributeOperatingAttention(both, healthNow)).toMatchObject({
      attribution: {
        recommendation: expect.stringMatching(
          /^Mention the 4 closed worktrees inside places and 3 deleted branches in/u,
        ),
      },
    });
  });

  it("tells what a recovered miss of agent memory lost, as no owner work", () => {
    const recovered = {
      ...items.agent_memory_unattributed,
      state: "informational" as const,
      recoveredAt: healthNow.toISOString(),
    };
    expect(attributeOperatingAttention(recovered, healthNow)).toMatchObject({
      requiresUserAction: false,
      attribution: {
        actor: "agent memory",
        requiresUserAction: false,
        recommendation:
          "Say in the turn report that 5 hook answers carried no memory; it is not recovered",
      },
    });
  });

  it.each(["hub_forbidden", "hub_unauthorized", "token_file_unreadable"] as const)(
    "reads an old %s Hub cause as the resident's own work, no credential notice (ADR-0694)",
    (failureCode) => {
      expect(
        attributeOperatingAttention(
          { ...items.knowledge_convergence_owner, failureCode },
          healthNow,
        ),
      ).toMatchObject({
        requiresUserAction: false,
        attribution: {
          actor: "knowledge resident",
          consequence: null,
          recommendation: "Observe ownership again on the next cycle",
        },
      });
    },
  );

  it("gives the owner a hand-written owner file that names the retired Hub (ADR-0694)", () => {
    expect(
      attributeOperatingAttention(
        {
          ...items.knowledge_convergence_owner,
          reason: "convergence_owner_hub_retired",
          failureCode: null,
        },
        healthNow,
      ),
    ).toMatchObject({
      requiresUserAction: true,
      actionOwner: "user",
      attribution: {
        actor: "owner",
        consequence: "owner_host_file",
        recommendation: "Remove the hand-written owner file that names the retired Hub",
      },
    });
  });

  it("holds continuity and pending declarations as Lervo work while preserving stale re-verification", () => {
    // ADR-0561: continuity outside the policy limits is Lervo debt, never an owner decision.
    expect(
      attributeOperatingAttention(
        { ...items.knowledge_convergence_continuity, severity: "lervo_debt" },
        healthNow,
      ),
    ).toMatchObject({
      requiresUserAction: false,
      attribution: { actor: "knowledge resident", consequence: null },
    });
    // A stored pending_user_approval declaration waits on no one.
    expect(
      attributeOperatingAttention(
        { ...items.knowledge_lifecycle, issueCode: "turn_approval_pending" },
        healthNow,
      ).requiresUserAction,
    ).toBe(false);
    // ADR-0561: a reviewed layout plan is Lervo's own cross-checked work, never owner work.
    expect(
      attributeOperatingAttention(
        {
          ...items.knowledge_lifecycle,
          issueCode: "repository_layout_review_required",
          instruction: "lervo migrate knowledge",
        },
        healthNow,
      ),
    ).toMatchObject({ requiresUserAction: false, attribution: { consequence: null } });
    // ADR-0708: only held supersession uses this kind now; nothing in it needs a gh login.
    expect(
      attributeOperatingAttention(
        { ...items.knowledge_publication, detail: "gh pr exit 1 auth" },
        healthNow,
      ),
    ).toMatchObject({ requiresUserAction: false, attribution: { consequence: null } });
    expect(
      attributeOperatingAttention(items.knowledge_publication, healthNow).requiresUserAction,
    ).toBe(false);
    const instruction = "Re-verify against the repository before acting.";
    expect(
      attributeOperatingAttention(
        { ...items.workstream_approval, state: "stale", instruction },
        healthNow,
      ),
    ).toMatchObject({ instruction, requiresUserAction: false, blocking: false });
  });
  it("attributes settled decisions and review chores to Lervo, retaining their source instructions", () => {
    const held: OperatingAttentionItemV1 = {
      ...base,
      kind: "captured_decision",
      itemId: "capture",
      state: "lervo_debt",
      heldKind: "decision",
      captureId: "capture",
      captureSource: "conversation",
      title: "Settled choice",
      capturedAt: "2026-10-30T02:00:00.000Z",
    };
    expect(attributeOperatingAttention(held, healthNow)).toMatchObject({
      actionOwner: "agent",
      requiresUserAction: false,
      recordedInstruction: base.instruction,
      attribution: { actor: "knowledge resident", ageMilliseconds: 86_400_000, consequence: null },
    });
    // ADR-0561: freshness holds are Lervo debt with backoff, shown with their age.
    const blocked: OperatingAttentionItemV1 = {
      ...base,
      kind: "document_freshness_blocked",
      itemId: "freshness",
      state: "lervo_debt",
      reasonCode: "cross_check_disagreement_repeated",
      documentPath: "README.md",
      attempts: 1,
      since: "2026-10-30T02:00:00.000Z",
      retryAt: "2026-10-31T02:00:00.000Z",
    };
    expect(attributeOperatingAttention(blocked, healthNow)).toMatchObject({
      requiresUserAction: false,
      attribution: {
        actor: "resident freshness cycle",
        consequence: null,
        ageMilliseconds: 86_400_000,
      },
    });
  });

  it("requires a structured consequential effect and never infers authority from review text", () => {
    const candidate: OperatingAttentionItemV1 = {
      ...base,
      kind: "document_freshness_candidate",
      itemId: "freshness",
      state: "lervo_debt",
      candidateId: "candidate",
      documentPath: "README.md",
      priorityClass: "canonical",
      changeClasses: ["statement"],
      hunkCount: 1,
      heldReason: "cross_check_response_invalid",
      retryAt: null,
      instruction: "Review and approve this freshness candidate.",
    };
    expect(attributeOperatingAttention(candidate, healthNow)).toMatchObject({
      requiresUserAction: false,
      attribution: { inspectCommand: "lervo knowledge freshness review candidate" },
    });
    const lifecycle: OperatingAttentionItemV1 = {
      ...base,
      kind: "knowledge_lifecycle",
      itemId: "lifecycle",
      state: "action_required",
      issueCode: "turn_approval_pending",
      detail: null,
    };
    expect(attributeOperatingAttention(lifecycle, healthNow)).toMatchObject({
      requiresUserAction: false,
      attribution: { actor: "resident", consequence: null },
    });
    // ADR-0561: a missing delegation for capture is Lervo debt, never owner work.
    const scope: OperatingAttentionItemV1 = {
      ...base,
      kind: "instruction_capture_blocked",
      itemId: "authority",
      state: "lervo_debt",
      reasonCode: "knowledge_authority_unavailable",
      queuedCount: 1,
      since: "2026-10-30T02:00:00.000Z",
    };
    expect(attributeOperatingAttention(scope, healthNow)).toMatchObject({
      requiresUserAction: false,
      attribution: {
        actor: "knowledge resident",
        consequence: null,
        inspectCommand: "lervo knowledge convergence doctor --json",
      },
    });
  });
});

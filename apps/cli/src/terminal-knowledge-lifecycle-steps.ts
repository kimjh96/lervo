// The steps of one knowledge lifecycle inspection: each asks the plans and the lint about one scan
// and answers with lifecycle issues. When to inspect, and what is recorded, is decided in
// `terminal-knowledge-lifecycle-inspection.ts`.
import {
  createKnowledgeInstructionBootstrapPlan,
  createKnowledgeInstructionBridgePlan,
  createRepositoryLayoutMigrationPlan,
  DOCUMENT_ANSWERS_UNREAD,
  documentDerivations,
  documentDriftAttentionIssues,
  documentNormalizationProcedure,
  inspectConfiguredDocumentNormalization,
  inspectStructuralKnowledge,
  lintRepositoryKnowledge,
  RepositoryKnowledgeError,
  type RecordedGenerations,
  type RepositoryKnowledgeLintOptions,
} from "@lervo/repository-knowledge";

import { documentRouteDeferralAdvisories } from "./document-route-deferral-attention.js";
import { heldRegistryItemAdvisories } from "./registry-hold-lines.js";
import type { TerminalLifecycleInspection } from "./terminal-hook-contract.js";
import type { TerminalKnowledgeLifecycleCacheEntry } from "./terminal-knowledge-lifecycle-cache.js";
import type { InspectionScan, KeepReadings } from "./terminal-knowledge-lifecycle-readings.js";
import { failureIdentity } from "./work-save-failures.js";

type LifecycleIssue = TerminalLifecycleInspection["issues"][number];

/** Few enough that drift never crowds lifecycle gates out of the twelve-item prompt context. */
const TERMINAL_DRIFT_ATTENTION_ITEMS = 4;

/** The failures of a step: they say nothing of the repository, so no result with one is recorded. */
export const TRANSIENT_INSPECTION_FAILURES = new Set([
  "instruction_canonical_bootstrap_failed",
  "repository_layout_inspection_failed",
  "repository_knowledge_inspection_failed",
  "claude_instruction_bridge_inspection_failed",
  "repository_knowledge_lint_inspection_failed",
  "document_normalization_inspection_failed",
]);

function lifecycleFailure(input: {
  code: string;
  command: string;
  error: unknown;
}): LifecycleIssue {
  return {
    code: input.code,
    command: input.command,
    ...(input.error instanceof RepositoryKnowledgeError
      ? {
          detail:
            input.error.publicDiagnostic === undefined
              ? input.error.code
              : `${input.error.publicDiagnostic.code}: ${input.error.publicDiagnostic.message}`,
        }
      : {}),
    cause: failureIdentity(input.error),
  };
}

function sharedScan(scan: InspectionScan | undefined) {
  return scan === undefined ? {} : { preparedScan: scan };
}

/**
 * What waits for a structural plan. A plan is made only once the one before it has nothing to do,
 * because each reads what the earlier one would write. They share what a document came to, so none
 * writes a concept file again (ADR-1045).
 */
export async function inspectStructuralLifecycle(input: {
  root: string;
  preparedScan: InspectionScan | undefined;
  documentFacts: RepositoryKnowledgeLintOptions["documentFacts"];
  /** The concept registry, read once for every step that asks it. */
  preparedConcepts?: RepositoryKnowledgeLintOptions["preparedConcepts"];
  /** What Lervo's generations record, read with the scan. */
  generations?: RecordedGenerations | undefined;
}): Promise<{
  issues: LifecycleIssue[];
  advisories: LifecycleIssue[];
  /**
   * How the text of code files could still change these findings: not at all, or only by making the
   * generated knowledge one of the present sources. `read` when a step may have read some.
   */
  code: "unread" | "tells_the_generation" | "read";
}> {
  const prepared = { preparedScan: input.preparedScan, documentFacts: input.documentFacts };
  const derivations = documentDerivations();
  const issues: LifecycleIssue[] = [];
  let instructionBootstrapStatus:
    Awaited<ReturnType<typeof createKnowledgeInstructionBootstrapPlan>>["status"] | null = null;
  try {
    const instructionBootstrap = await createKnowledgeInstructionBootstrapPlan({
      repositoryRoot: input.root,
      ...sharedScan(input.preparedScan),
    });
    instructionBootstrapStatus = instructionBootstrap.status;
  } catch (error) {
    issues.push(
      lifecycleFailure({
        code: "instruction_canonical_bootstrap_failed",
        command: "lervo migrate knowledge",
        error,
      }),
    );
  }
  if (instructionBootstrapStatus !== null && instructionBootstrapStatus !== "not_applicable") {
    issues.push({
      code: `instruction_canonical_bootstrap_${instructionBootstrapStatus}`,
      command: "lervo migrate knowledge",
    });
  }

  let layout: Awaited<ReturnType<typeof createRepositoryLayoutMigrationPlan>> | null = null;
  if (instructionBootstrapStatus === "not_applicable") {
    try {
      layout = await createRepositoryLayoutMigrationPlan({
        repositoryRoot: input.root,
        ...prepared,
        preparedConcepts: input.preparedConcepts,
        generatedPaths: input.generations?.paths,
        derivations,
      });
    } catch (error) {
      issues.push(
        lifecycleFailure({
          code: "repository_layout_inspection_failed",
          command: "lervo migrate knowledge",
          error,
        }),
      );
    }
  }
  // ADR-0561: a reviewed layout plan is applied by Lervo itself after an independent cross-check.
  if (layout !== null && layout.status !== "current") {
    issues.push({ code: `repository_layout_${layout.status}`, command: "lervo migrate knowledge" });
  }
  // ADR-0476: a document waiting for a semantic route is attention, never a lifecycle gate; so
  // is a registry file the plan held instead of reading (owner rule rule_71ba2fb3).
  const advisories =
    layout === null
      ? []
      : [
          ...documentRouteDeferralAdvisories(layout.deferredDocuments),
          ...heldRegistryItemAdvisories(layout.heldRegistryItems ?? []),
        ];

  // A plan that moves a document rewrites its name in every file, and fails on code it cannot parse
  // then. One that moves none takes only the hash of a code file, into bytes it would write.
  let code: "unread" | "tells_the_generation" | "read" =
    layout !== null && layout.moves.length === 0 ? "unread" : "read";
  let structuralCurrent = false;
  if (layout?.status === "current") {
    try {
      const structural = await inspectStructuralKnowledge({
        repositoryRoot: input.root,
        ...prepared,
        preparedConcepts: input.preparedConcepts,
        generations: input.generations,
        derivations,
      });
      structuralCurrent = structural.current;
      code = structural.ofOtherSources && code === "unread" ? "tells_the_generation" : "read";
      if (!structuralCurrent) {
        issues.push({
          code: `repository_knowledge_${structural.status}`,
          command: "lervo migrate knowledge",
        });
      }
    } catch (error) {
      issues.push(
        lifecycleFailure({
          code: "repository_knowledge_inspection_failed",
          command: "lervo migrate knowledge",
          error,
        }),
      );
    }
  }

  if (structuralCurrent) {
    try {
      const bridge = await createKnowledgeInstructionBridgePlan({
        repositoryRoot: input.root,
        provider: "claude",
        ...prepared,
        preparedConcepts: input.preparedConcepts,
        derivations,
      });
      if (bridge.status !== "current") {
        issues.push({
          code: `claude_instruction_bridge_${bridge.status}`,
          command: "lervo migrate knowledge",
        });
      }
    } catch (error) {
      issues.push(
        lifecycleFailure({
          code: "claude_instruction_bridge_inspection_failed",
          command: "lervo migrate knowledge",
          error,
        }),
      );
    }
  }
  return { issues, advisories, code };
}

/**
 * What the lint and the document normalization find. The lint gets no execution evidence: whether a
 * cited event is still held is a warning, and this takes only the errors, the coverage, and the
 * document drift of a lint (ADR-1177). `holdsUntil` is when a review date changes that drift.
 */
export async function inspectValidationLifecycle(input: {
  root: string;
  preparedScan: InspectionScan | undefined;
  stalenessGit: RepositoryKnowledgeLintOptions["stalenessGit"];
  documentFacts: RepositoryKnowledgeLintOptions["documentFacts"];
  /** The concept registry, read once for every step that asks it. */
  preparedConcepts?: RepositoryKnowledgeLintOptions["preparedConcepts"];
  keepReadings: KeepReadings | undefined;
}): Promise<
  TerminalKnowledgeLifecycleCacheEntry & {
    holdsUntil: string | null;
    /** Whether no other text of code could make a generation of the present sources be found broken. */
    generatedOutputsHold: boolean;
    /** Why the drift was judged without the settled answers; null when they were read. */
    answersUnread: string | null;
  }
> {
  const lintIssues: LifecycleIssue[] = [];
  let advisories: LifecycleIssue[] = [];
  let holdsUntil: string | null = null;
  let generatedOutputsHold = false;
  let answersUnread: string | null = null;
  let normalization: Awaited<ReturnType<typeof inspectConfiguredDocumentNormalization>> | undefined;
  let normalizationError: unknown;
  const documentFacts =
    input.documentFacts === undefined ? {} : { documentFacts: input.documentFacts };
  try {
    normalization = await inspectConfiguredDocumentNormalization({
      repositoryRoot: input.root,
      ...sharedScan(input.preparedScan),
      ...documentFacts,
    });
  } catch (error) {
    normalizationError = error;
  }

  try {
    const lint = await lintRepositoryKnowledge(input.root, {
      ...sharedScan(input.preparedScan),
      ...(normalization === undefined ? {} : { preparedNormalization: normalization }),
      ...(input.stalenessGit === undefined ? {} : { stalenessGit: input.stalenessGit }),
      ...documentFacts,
      preparedConcepts: input.preparedConcepts,
      relationWeb: input.keepReadings === undefined ? "read" : "refresh",
      asksGeneratedOutputs: input.keepReadings !== undefined,
    });
    input.keepReadings?.(lint.unstoredPreparationCaches ?? []);
    // Drift warnings are agent-owned attention, never lifecycle gates (ADR-0464).
    advisories = documentDriftAttentionIssues(lint, TERMINAL_DRIFT_ATTENTION_ITEMS);
    const unread = lint.issues.find(({ code }) => code === DOCUMENT_ANSWERS_UNREAD);
    if (unread !== undefined) answersUnread = [unread.code, ...(unread.reasons ?? [])].join(": ");
    holdsUntil = lint.documentStaleness?.nextReviewDueAt ?? null;
    generatedOutputsHold = lint.generatedOutputsHold === true;
    if (lint.coverage !== "complete" || !lint.valid) {
      lintIssues.push({
        code: "repository_knowledge_lint_failed",
        command: "lervo knowledge lint",
      });
    }
  } catch (error) {
    lintIssues.push(
      lifecycleFailure({
        code: "repository_knowledge_lint_inspection_failed",
        command: "lervo knowledge lint",
        error,
      }),
    );
  }

  if (normalization !== undefined) {
    if (normalization.pendingDocuments.length > 0) {
      // ADR-0530: background convergence owns normalization, so pending documents are attention
      // that never gates a turn, a declaration, or a checkpoint.
      advisories.push({
        code: "document_normalization_pending",
        command: documentNormalizationProcedure(normalization.pendingDocuments.length),
      });
    }
    // ADR-0653: a document too large to normalize is attention until the migration splits it;
    // one the split keeps whole needs an owner decision, which the migration cannot make.
    const named = (documents: typeof normalization.oversizedDocuments) =>
      documents.map((document) => `${document.path} (${document.byteCount} bytes)`).join(", ");
    const splittable = normalization.oversizedDocuments.filter((item) => item.splittable);
    const keptWhole = normalization.oversizedDocuments.filter((item) => !item.splittable);
    if (splittable.length > 0)
      advisories.push({
        code: "document_too_large_to_normalize",
        command: "lervo migrate knowledge",
        detail: named(splittable),
      });
    if (keptWhole.length > 0)
      advisories.push({
        code: "document_kept_whole_for_size",
        command:
          "Split the document by its headings, or list it under normalization.exclude in .lervo/knowledge/policy.yaml",
        detail: named(keptWhole),
      });
  } else {
    lintIssues.push(
      lifecycleFailure({
        code: "document_normalization_inspection_failed",
        command: "lervo migrate knowledge --provider codex",
        error: normalizationError,
      }),
    );
  }
  return { issues: lintIssues, advisories, holdsUntil, generatedOutputsHold, answersUnread };
}

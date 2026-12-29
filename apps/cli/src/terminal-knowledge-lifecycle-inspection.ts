import {
  documentDriftAttentionIssues,
  documentNormalizationProcedure,
} from "@lervo/repository-knowledge";
import {
  createKnowledgeInstructionBootstrapPlan,
  createKnowledgeInstructionBridgePlan,
  createKnowledgeMigrationPlan,
  createRepositoryLayoutMigrationPlan,
  inspectConfiguredDocumentNormalization,
  lintRepositoryKnowledge,
  assertNoKnowledgeMaterializationTransaction,
  RepositoryKnowledgeError,
  type KnowledgeMaterializationSettlement,
  type RepositoryKnowledgeLintOptions,
  type RepositorySupplementalSource,
} from "@lervo/repository-knowledge";
import { terminalHookKnowledgeMaterializationSettlement } from "./knowledge-materialization-wait.js";
import { documentRouteDeferralAdvisories } from "./document-route-deferral-attention.js";
import { heldRegistryItemAdvisories } from "./registry-hold-lines.js";
import { captureTerminalRepositorySnapshot } from "./terminal-repository-snapshot.js";

import type { TerminalLifecycleInspection } from "./terminal-hook-contract.js";
import {
  inspectionHistory,
  inspectionScan,
  type InspectionScan,
  type KeepReadings,
} from "./terminal-knowledge-lifecycle-readings.js";
import { failureIdentity } from "./work-save-failures.js";
import {
  readRecordedKnowledgeLifecycle,
  readTerminalKnowledgeLifecycleCacheEntry,
  writeTerminalKnowledgeLifecycleCache,
  type RecordedKnowledgeLifecycle,
  type TerminalKnowledgeLifecycleCacheEntry,
} from "./terminal-knowledge-lifecycle-cache.js";

type LifecycleIssue = TerminalLifecycleInspection["issues"][number];

/** Few enough that drift never crowds lifecycle gates out of the twelve-item prompt context. */
const TERMINAL_DRIFT_ATTENTION_ITEMS = 4;

const TRANSIENT_INSPECTION_FAILURES = new Set([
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

async function inspectStructuralLifecycle(input: {
  root: string;
  supplementalSources: RepositorySupplementalSource[];
  preparedScan: InspectionScan | undefined;
}): Promise<{ issues: LifecycleIssue[]; advisories: LifecycleIssue[] }> {
  const issues: LifecycleIssue[] = [];
  let instructionBootstrapStatus:
    Awaited<ReturnType<typeof createKnowledgeInstructionBootstrapPlan>>["status"] | null = null;
  try {
    const instructionBootstrap = await createKnowledgeInstructionBootstrapPlan({
      repositoryRoot: input.root,
      supplementalSources: input.supplementalSources,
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
        supplementalSources: input.supplementalSources,
        ...sharedScan(input.preparedScan),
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

  let structuralCurrent = false;
  if (layout?.status === "current") {
    try {
      const structural = await createKnowledgeMigrationPlan({
        repositoryRoot: input.root,
        mode: "migrate",
        supplementalSources: input.supplementalSources,
        ...sharedScan(input.preparedScan),
      });
      structuralCurrent = structural.operations.every((item) => item.action === "unchanged");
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
        supplementalSources: input.supplementalSources,
        ...sharedScan(input.preparedScan),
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
  return { issues, advisories };
}

async function inspectValidationLifecycle(input: {
  root: string;
  supplementalSources: RepositorySupplementalSource[];
  preparedScan: InspectionScan | undefined;
  stalenessGit: RepositoryKnowledgeLintOptions["stalenessGit"];
}): Promise<TerminalKnowledgeLifecycleCacheEntry> {
  const lintIssues: LifecycleIssue[] = [];
  let advisories: LifecycleIssue[] = [];
  let normalization: Awaited<ReturnType<typeof inspectConfiguredDocumentNormalization>> | undefined;
  let normalizationError: unknown;
  try {
    normalization = await inspectConfiguredDocumentNormalization({
      repositoryRoot: input.root,
      supplementalSources: input.supplementalSources,
      ...sharedScan(input.preparedScan),
    });
  } catch (error) {
    normalizationError = error;
  }

  try {
    const lint = await lintRepositoryKnowledge(input.root, {
      supplementalSources: input.supplementalSources,
      ...sharedScan(input.preparedScan),
      ...(normalization === undefined ? {} : { preparedNormalization: normalization }),
      ...(input.stalenessGit === undefined ? {} : { stalenessGit: input.stalenessGit }),
    });
    // Drift warnings are agent-owned attention, never lifecycle gates (ADR-0464).
    advisories = documentDriftAttentionIssues(lint, TERMINAL_DRIFT_ATTENTION_ITEMS);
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
  return { issues: lintIssues, advisories };
}

interface TerminalRepositoryKnowledgeInput {
  root: string;
  repositoryRevision: string;
  supplementalSources: RepositorySupplementalSource[];
  /** Defaults to the hook-bounded wait; foreground commands pass their own settlement. */
  materialization?: KnowledgeMaterializationSettlement | undefined;
  /** Absent, the inspection reads every file and keeps nothing. */
  keepReadings?: KeepReadings | undefined;
}

/**
 * The last lifecycle a complete inspection recorded, for operating attention (ADR-0923): the
 * checkout's own entry when it describes this revision, otherwise the newer of the checkout's and
 * the repository's. The resident keeps only the repository's entry fresh, and a linked worktree
 * has no resident. Null only when neither was ever recorded.
 */
export async function readRecordedTerminalRepositoryKnowledge(
  input: Omit<TerminalRepositoryKnowledgeInput, "supplementalSources"> & {
    /** The registered repository; the checkout itself unless the checkout is a linked worktree. */
    repositoryRoot: string;
  },
): Promise<RecordedKnowledgeLifecycle | null> {
  await (input.materialization ?? terminalHookKnowledgeMaterializationSettlement(input.root)).run(
    () => assertNoKnowledgeMaterializationTransaction({ repositoryRoot: input.root }),
  );
  const { root, repositoryRoot, repositoryRevision } = input;
  const own = await readRecordedKnowledgeLifecycle({ root, repositoryRevision });
  if (own?.current === true || repositoryRoot === root) return own;
  const shared = await readRecordedKnowledgeLifecycle({ root: repositoryRoot, repositoryRevision });
  if (own === null || shared === null) return own ?? shared;
  return shared.current || shared.recordedAt > own.recordedAt ? shared : own;
}

/**
 * What became of one background recording: `repository_changed` when the files moved on while it
 * ran, so its result describes no single state, and `not_recorded` for any other failure.
 */
type KnowledgeLifecycleRecording = "recorded" | "repository_changed" | "not_recorded";

/**
 * Records the lifecycle of the repository's present bytes for the readers above. The resident runs
 * it away from every command. It reads no execution events, as the resident's own currency
 * inspection does not, because collecting them walks the whole event log; a gate that needs them
 * still inspects for itself.
 */
export async function recordRepositoryKnowledgeLifecycle(
  root: string,
  repositoryRevision: string,
): Promise<KnowledgeLifecycleRecording> {
  const { recorded } = await inspectAndRecord({
    root,
    repositoryRevision,
    supplementalSources: [],
  });
  if (recorded) return "recorded";
  // A file that vanished mid-run can also fail the inspection, so the revision decides.
  const revision = await presentRevision(root);
  return revision !== null && revision !== repositoryRevision
    ? "repository_changed"
    : "not_recorded";
}

function presentRevision(root: string): Promise<string | null> {
  return captureTerminalRepositorySnapshot(root)
    .then((snapshot) => snapshot.revision)
    .catch(() => null);
}

/** Lifecycle gates only; drift advisories never block a turn, declaration, or checkpoint. */
export async function inspectTerminalRepositoryKnowledgeLifecycle(
  input: TerminalRepositoryKnowledgeInput,
): Promise<LifecycleIssue[]> {
  return (await inspectTerminalRepositoryKnowledge(input)).issues;
}

/** Lifecycle gates plus bounded, agent-owned document drift advisories for attention. */
export async function inspectTerminalRepositoryKnowledge(
  input: TerminalRepositoryKnowledgeInput,
): Promise<TerminalKnowledgeLifecycleCacheEntry> {
  return (await inspectAndRecord(input)).entry;
}

/** One inspection, and whether the entry for its revision is on disk afterwards. */
async function inspectAndRecord(
  input: TerminalRepositoryKnowledgeInput,
): Promise<{ entry: TerminalKnowledgeLifecycleCacheEntry; recorded: boolean }> {
  await (input.materialization ?? terminalHookKnowledgeMaterializationSettlement(input.root)).run(
    () => assertNoKnowledgeMaterializationTransaction({ repositoryRoot: input.root }),
  );
  const cached = await readTerminalKnowledgeLifecycleCacheEntry(input);
  if (cached !== null) return { entry: cached, recorded: true };
  const preparedScan = await inspectionScan(input).catch(() => undefined);
  const [structuralIssues, validationIssues] = await inspectionHistory(input, (stalenessGit) => {
    const { root, supplementalSources } = input;
    const inspected = { root, supplementalSources, preparedScan };
    return Promise.all([
      inspectStructuralLifecycle(inspected),
      inspectValidationLifecycle({ ...inspected, stalenessGit }),
    ]);
  });
  const issues = [...structuralIssues.issues, ...validationIssues.issues];
  const advisories = [...structuralIssues.advisories, ...validationIssues.advisories];
  let recorded = false;
  if (
    preparedScan !== undefined &&
    !issues.some((issue) => TRANSIENT_INSPECTION_FAILURES.has(issue.code))
  ) {
    if ((await presentRevision(input.root)) === input.repositoryRevision) {
      recorded = await writeTerminalKnowledgeLifecycleCache({ ...input, issues, advisories }).then(
        () => true,
        () => false,
      );
    }
  }
  return { entry: { issues, advisories }, recorded };
}

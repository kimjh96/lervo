import { prepareTerminalInstructionPreamble } from "./terminal-instruction-context.js";
import { extractTerminalFindAnchors, formatTerminalFindPointer } from "./terminal-find-anchors.js";
import { documentIdForPath, observeContextPreparation } from "@lervo/context";
import { openProjectStorage } from "@lervo/project-storage";
import {
  canonicalJson,
  listCanonicalizationCandidates,
  loadRepositoryKnowledgePolicy,
  sha256,
  workstreamFreshnessPolicy,
  type TerminalIntegrationProvider,
} from "@lervo/repository-knowledge";
import { inspectKnowledgeResidentHealth } from "@lervo/repository-knowledge-runtime";
import { createSearchQueryProjection, searchQueryProjectorBuildId } from "@lervo/search";

import { createOperatingAttentionReport } from "./operating-attention-projection.js";
import {
  assembleCompactTerminalContext,
  formatCompactTerminalPreamble,
  formatCompactWorkstreamContext,
  staleWorkstreamEntryCount,
} from "./terminal-compact-format.js";
import type { PreparedTerminalPromptContext } from "./terminal-prompt-context.js";
import { readRepositoryHealth } from "./repository-health-reader.js";
import { formatLearnedNotice } from "./learned-notice-format.js";
import { pendingTurnGovernance, readTurnGovernance } from "./turn-governance.js";
import { readLearnedNotice, readLearnedNoticeCursor } from "./learned-notice-state.js";
import { captureTerminalRepositorySnapshot } from "./terminal-repository-snapshot.js";
import type { TerminalStageObservationPort } from "./terminal-stage-observation.js";
import type { TerminalWorkspaceBinding } from "./terminal-workspace-lifecycle.js";
import { observeWorkstreamFreshness } from "./workstream-repository-head.js";
import { verifiedCurrentWorkstream } from "./workstream-services.js";
import {
  repositoryKnowledgeSnapshotId,
  terminalKnowledgeSnapshotId,
} from "./terminal-knowledge-snapshot.js";
import { terminalWorkOf, type TerminalWorkSession } from "./terminal-work-context.js";

export {
  terminalKnowledgeSnapshotId,
  prefetchTerminalPromptContext,
} from "./terminal-knowledge-snapshot.js";

/** Compact prompts never project queries; this deterministic projector truthfully emits none. */
const compactQueryProjector = {
  id: "lervo.terminal-compact",
  version: 1,
  buildId: searchQueryProjectorBuildId("lervo.terminal-compact-projector.v1"),
};

/**
 * What a turn is shown when its budget allows, in the order it yields. ADR-0549: the learned notice
 * is information, so it yields to owner rules and find pointers. ADR-0700: the agent's own work
 * comes last. The governance check and the learned notice are short and count as shown only once
 * delivered; the work is one `lervo work list` away.
 */
function optionalTurnLines(
  pointers: Parameters<typeof formatTerminalFindPointer>[0][],
  governance: { readonly line: string } | null,
  learned: { readonly line: string } | null,
  work: readonly string[],
): string[] {
  return [
    ...pointers.map(formatTerminalFindPointer),
    ...(governance === null ? [] : [governance.line]),
    ...(learned === null ? [] : [learned.line]),
    ...work,
  ];
}

/**
 * Compact terminal context keeps every prompt fast and small: the continuation headline, decisions
 * the user owns, and blocking attention. It runs no provider projection and no document retrieval;
 * repository rules stay on demand through `lervo knowledge query`, as AGENTS.md requires.
 */
export async function prepareCompactTerminalPromptContext(input: {
  root: string;
  /** The checkout whose bytes the context describes; defaults to `root`. */
  executionRoot?: string;
  prompt: string;
  provider: TerminalIntegrationProvider;
  workspaceBinding: TerminalWorkspaceBinding | null;
  timing: TerminalStageObservationPort;
  declarationInstruction: string;
  workSession?: TerminalWorkSession;
}): Promise<PreparedTerminalPromptContext> {
  const requestDigest = sha256(input.prompt);
  const observedAt = new Date();
  // The checkout's own bytes: its snapshot, knowledge snapshot, policy, and pointers. Everything
  // shared, from the store to health and owner rules, comes from the repository at `root`.
  const checkout = input.executionRoot ?? input.root;
  const repositorySnapshot = await input.timing.measure("repository_snapshot", () =>
    captureTerminalRepositorySnapshot(checkout, input.timing.deadlineMs),
  );
  const [sourceSnapshotId, query, canonicalization, health, repositoryHealth, learned, governance] =
    await Promise.all([
      input.timing.measure("corpus_preparation", async () => {
        if (checkout === input.root)
          return terminalKnowledgeSnapshotId(checkout, repositorySnapshot.revision);
        // A linked worktree ranks against the repository's knowledge and never scans its own
        // (ADR-0633). With none cached, this prompt degrades at once instead of at the deadline,
        // and Stop's prefetch computes it for the next prompt.
        const repository = await repositoryKnowledgeSnapshotId(input.root);
        if (repository === null)
          throw new Error("The repository's knowledge snapshot is not cached.");
        return repository;
      }),
      input.timing.measure("query_projection", async () => {
        const storage = await openProjectStorage(input.root);
        try {
          const [policy, currentWorkstream] = await Promise.all([
            loadRepositoryKnowledgePolicy(checkout),
            verifiedCurrentWorkstream(storage, checkout),
          ]);
          const workstreamFreshness =
            currentWorkstream === null
              ? null
              : await observeWorkstreamFreshness({
                  root: checkout,
                  snapshot: currentWorkstream,
                  policy: workstreamFreshnessPolicy(policy),
                  observedAt,
                });
          const queryProjection = createSearchQueryProjection({
            projector: compactQueryProjector,
            requestDigest,
            contextDigest: sha256(canonicalJson({ contextRequirement: "none" })),
            projectorResultDigest: sha256("lervo.terminal-compact.no-queries"),
            requestedLanguage: policy.publication.language,
            queries: [],
            durationMs: 0,
            status: "empty",
          });
          return {
            publicationLanguage: policy.publication.language,
            queryProjection,
            currentWorkstream,
            workstreamFreshness,
            work: await terminalWorkOf(storage, input.workSession),
            projectId: storage.manifest.projectId,
          };
        } finally {
          await storage.close();
        }
      }),
      listCanonicalizationCandidates(input.root).then(
        (candidates) => ({ coverage: "complete" as const, candidates }),
        () => ({ coverage: "unavailable" as const, candidates: [] }),
      ),
      inspectKnowledgeResidentHealth(input.root),
      readRepositoryHealth({
        root: input.root,
        repositoryRevision: repositorySnapshot.revision,
        now: observedAt,
        acceptEarlierRevision: true,
      }),
      pendingLearnedNotice(input.root),
      readTurnGovernance(input.root).then(pendingTurnGovernance, () => null),
    ]);
  const attention = createOperatingAttentionReport({
    projectId: query.projectId,
    workstream: query.currentWorkstream,
    workstreamFreshness: query.workstreamFreshness,
    canonicalization,
    knowledgeLifecycle: { coverage: "unavailable", issues: [] },
    health: repositoryHealth,
    observedAt,
  });
  const preamble = formatCompactTerminalPreamble({
    publicationLanguage: query.publicationLanguage,
    workHeadline: query.work.headline,
    workspaceBinding: input.workspaceBinding,
    attention,
    declarationInstruction: input.declarationInstruction,
    backgroundKnowledgeActive:
      input.workspaceBinding?.executionKind === "worker" || health.status === "healthy",
    workstreamPresent: query.currentWorkstream !== null,
    repositoryRevision: repositorySnapshot.revision,
    staleWorkstreamEntryCount: staleWorkstreamEntryCount(
      attention,
      query.currentWorkstream,
      query.workstreamFreshness,
    ),
  });
  // ADR-0538: exact anchors point at named skills, decisions, and nested instructions. A prompt is
  // partial evidence of scope, so anchors never narrow owner-rule selection.
  const anchors = extractTerminalFindAnchors(input.prompt, repositorySnapshot.files);
  const instructions = await prepareTerminalInstructionPreamble({
    root: input.root,
    preamble,
    maximumBytes: 4096,
    prompt: input.prompt,
    optionalLines: optionalTurnLines(anchors.pointers, governance, learned, query.work.lines),
    sourceSnapshotId,
  });
  // Only pointers that reached the context are selected; their bodies are never loaded here.
  const selectedPointers = anchors.pointers
    .slice(0, instructions.optionalLineCount)
    .map(({ path, contentHash, kind }) => ({ path, contentHash, kind }));
  const selected = selectedPointers.map((pointer) => ({
    sourceId: documentIdForPath(pointer.path),
    contentHash: pointer.contentHash,
  }));
  const { additionalContext, workstream } = assembleCompactTerminalContext(
    instructions.preamble,
    query.currentWorkstream === null || query.workstreamFreshness === null
      ? null
      : formatCompactWorkstreamContext(query.currentWorkstream, query.workstreamFreshness),
  );
  return {
    quality: instructions.quality,
    preparationQuality: {
      ...observeContextPreparation({
        requestDigest,
        sourceSnapshotId,
        retrieval: anchors.pointers.length === 0 ? "not_run" : "completed",
        candidateCount: anchors.pointers.length === 0 ? null : anchors.pointers.length,
        selected,
        loads: selected.length === 0 ? [] : null,
      }),
      instructions: instructions.report,
    },
    additionalContext,
    sourceSnapshotId,
    recommendationCount: 0,
    documents: [],
    selectedPointers,
    repositoryRevision: repositorySnapshot.revision,
    repositoryFiles: repositorySnapshot.files,
    ...(repositorySnapshot.commits === undefined
      ? {}
      : { repositoryCommits: repositorySnapshot.commits }),
    workstream,
    attention,
    ...(learned === null ? {} : { learnedNotice: learned }),
    ...(governance === null ? {} : { governance }),
    grounding: {
      requestDigest,
      queryDigest: query.queryProjection.receipt.projectedQueryDigest,
      status: "abstain",
      workflowId: null,
      sourceClasses: [],
      subjectIds: [],
      retrievalQueries: [],
      providerIds: [],
      reasons: ["unmanaged_terminal_retrieval_only"],
      queryProjectionReceipt: query.queryProjection.receipt,
    },
    durableInstruction: {
      status: "ignored",
      ruleId: null,
      targetPath: null,
      reasonIds: ["unmanaged_terminal_retrieval_only"],
    },
    selection:
      selected.length === 0
        ? { disposition: "query_projection_missing", selectedCount: 0 }
        : { disposition: "selected", selectedCount: selected.length },
  };
}

/** ADR-0549: the prepared notice, unless an owner turn was already shown everything it covers. */
async function pendingLearnedNotice(root: string): Promise<{
  throughCommit: string;
  noticesThrough?: string;
  storeThrough?: number;
  line: string;
} | null> {
  const [notice, cursor] = await Promise.all([
    readLearnedNotice(root),
    readLearnedNoticeCursor(root),
  ]);
  if (notice?.throughCommit == null) return null;
  // ADR-0561: a journal notice newer than the last shown one is new even without a new commit.
  const newNotices =
    notice.noticesThrough !== undefined &&
    (cursor?.noticesShownThrough === undefined ||
      Date.parse(notice.noticesThrough) > Date.parse(cursor.noticesShownThrough));
  // ADR-0687: so is a store rule change newer than the last shown, and a store it could not read.
  const newStoreRules =
    notice.storeThrough !== undefined &&
    (cursor?.storeShownThrough === undefined || notice.storeThrough > cursor.storeShownThrough);
  if (
    notice.throughCommit === cursor?.shownThrough &&
    !newNotices &&
    !newStoreRules &&
    notice.storeUnread === undefined
  )
    return null;
  const line = formatLearnedNotice(notice);
  return line === null
    ? null
    : {
        throughCommit: notice.throughCommit,
        ...(notice.noticesThrough === undefined ? {} : { noticesThrough: notice.noticesThrough }),
        ...(notice.storeThrough === undefined ? {} : { storeThrough: notice.storeThrough }),
        line,
      };
}

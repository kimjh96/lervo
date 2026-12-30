import { prepareTerminalInstructionPreamble } from "./terminal-instruction-context.js";
import type { TurnLine } from "./terminal-turn-lines.js";
import { extractTerminalFindAnchors, formatTerminalFindPointer } from "./terminal-find-anchors.js";
import { documentIdForPath, observeContextPreparation } from "@lervo/context";
import {
  listCanonicalizationCandidates,
  sha256,
  type DocumentUnlinkedLine,
  type TerminalIntegrationProvider,
} from "@lervo/repository-knowledge";
import { inspectKnowledgeResidentHealth } from "@lervo/repository-knowledge-runtime";
import type { createSearchQueryProjection } from "@lervo/search";

import { createOperatingAttentionReport } from "./operating-attention-projection.js";
import {
  assembleCompactTerminalContext,
  formatCompactTerminalPreamble,
  formatCompactWorkstreamContext,
  staleWorkstreamEntryCount,
} from "./terminal-compact-format.js";
import type { PreparedTerminalPromptContext } from "./terminal-prompt-context.js";
import { terminalProviderSessionDigest } from "./terminal-event-coordinates.js";
import { outdatedWorktreeHookLine } from "./linked-worktree-hook-line.js";
import { readRepositoryHealth } from "./repository-health-reader.js";
import { formatLearnedNotice, LEARNED_NOTICE_CURSOR_UNREAD } from "./learned-notice-format.js";
import { pendingTurnGovernance } from "./turn-governance.js";
import { readTurnGovernance, TURN_GOVERNANCE_UNREAD } from "./turn-governance-record.js";
import {
  readLearnedNotice,
  readLearnedNoticeCursor,
  unshownLearnedNotice,
  type LearnedNoticeShown,
} from "./learned-notice-state.js";
import { preparedRepositoryCoordinates } from "./terminal-prepared-snapshot.js";
import { measureTerminalRepositorySnapshot } from "./terminal-repository-snapshot.js";
import type { TerminalStageObservationPort } from "./terminal-stage-observation.js";
import type { TerminalWorkspaceBinding } from "./terminal-workspace-lifecycle.js";
import { readCompactStore } from "./terminal-compact-store.js";
import {
  repositoryKnowledgeSnapshotId,
  terminalKnowledgeSnapshotId,
} from "./terminal-knowledge-snapshot.js";
import type { TerminalWorkSession } from "./terminal-work-context.js";
import { freshnessTurnDelta, NO_FRESHNESS_TURN_DELTA } from "./terminal-freshness-turn-delta.js";
import {
  OWNER_RULE_REPEATS_UNREAD,
  ownerRuleRepeatPromptLines,
} from "./owner-rule-repeat-attention.js";

export {
  terminalKnowledgeSnapshotId,
  prefetchTerminalPromptContext,
} from "./terminal-knowledge-snapshot.js";

/**
 * What a turn is shown when its budget allows, in the order it yields. ADR-0549: the learned notice
 * is information, so it yields to owner rules and find pointers. ADR-0716: documents the session's
 * earlier turn left suspect, and its summary-set change, come before it, since they are that
 * agent's unfinished work. ADR-0744: the agent's repeats of a rule today follow the pointers, since
 * the turn is the one to keep the rule. ADR-0700:
 * the agent's own work comes last. The governance check and the learned notice are short and count
 * as shown only once delivered; the work is one `lervo work list` away, and the suspects one
 * `lervo knowledge freshness suspects` away.
 */
function optionalTurnLines(
  pointers: readonly TurnLine[],
  { repeats, summary, stillSuspect, unlinked, turnEndUnread }: SessionTurnLines,
  governance: { readonly line: string } | null,
  learned: { readonly line: string } | null,
  work: readonly string[],
): TurnLine[] {
  const of = (kind: TurnLine["kind"], texts: readonly (string | undefined)[]): TurnLine[] =>
    texts.flatMap((text) => (text === undefined ? [] : [{ kind, text }]));
  return [
    ...pointers,
    ...of("repeat", repeats),
    ...of("governance", [governance?.line]),
    ...of("unlinked", [unlinked?.line]),
    ...of("turnEnd", [turnEndUnread ?? undefined]),
    ...of("summary", [summary ?? undefined]),
    ...of("suspect", stillSuspect),
    ...of("learned", [learned?.line]),
    ...of("work", work),
  ];
}

/**
 * A line of a kept record, and what delivering it marks as shown there; null for one that only
 * says the record could not be opened, so nothing is written over it.
 */
interface RecordLine<Shown> {
  readonly line: string;
  readonly shows: Shown | null;
}

/** A prompt reads the knowledge snapshot the resident cached; it never projects one itself. */
class KnowledgeSnapshotNotCached extends Error {
  readonly code = "knowledge_snapshot_not_cached";

  constructor() {
    super("The repository's knowledge snapshot is not cached.");
    this.name = "KnowledgeSnapshotNotCached";
  }
}

/** What a prompt's compact context is prepared from. */
interface CompactTerminalPromptInput {
  root: string;
  /** The checkout whose bytes the context describes; defaults to `root`. */
  executionRoot?: string;
  prompt: string;
  provider: TerminalIntegrationProvider;
  workspaceBinding: TerminalWorkspaceBinding | null;
  timing: TerminalStageObservationPort;
  declarationInstruction: string;
  workSession?: TerminalWorkSession;
  /** The provider session, whose earlier turn's open freshness suspicions this turn is told. */
  providerSessionId?: string;
  /** Whether the prompt's quality observation is recorded; defaults to true. */
  recordQuality?: boolean;
}

/**
 * Compact terminal context keeps every prompt fast and small: the continuation headline, decisions
 * the user owns, and blocking attention. It runs no provider projection and no document retrieval;
 * repository rules stay on demand through `lervo knowledge query`, as AGENTS.md requires.
 */
export async function prepareCompactTerminalPromptContext(
  input: CompactTerminalPromptInput,
): Promise<PreparedTerminalPromptContext> {
  const requestDigest = sha256(input.prompt);
  const observedAt = new Date();
  // The checkout's own bytes: its snapshot, knowledge snapshot, policy, and pointers. Everything
  // shared, from the store to health and owner rules, comes from the repository at `root`.
  const checkout = input.executionRoot ?? input.root;
  const repositorySnapshot = await measureTerminalRepositorySnapshot(checkout, input.timing);
  // ADR-0716 and ADR-0744: read beside the shared sources below, and awaited with them.
  const sessionLines = sessionTurnLines(input, checkout, observedAt);
  const [sourceSnapshotId, query, canonicalization, health, repositoryHealth, learned, governance] =
    await Promise.all([
      input.timing.measure("corpus_preparation", async () => {
        if (checkout === input.root)
          return terminalKnowledgeSnapshotId(checkout, repositorySnapshot.revision);
        // A linked worktree ranks against the repository's knowledge and never scans its own
        // (ADR-0633). With none cached, this prompt degrades at once instead of at the deadline,
        // and Stop's prefetch computes it for the next prompt.
        const repository = await repositoryKnowledgeSnapshotId(input.root);
        if (repository === null) throw new KnowledgeSnapshotNotCached();
        return repository;
      }),
      input.timing.measure("query_projection", () =>
        readCompactStore({
          root: input.root,
          checkout,
          workSession: input.workSession,
          requestDigest,
          observedAt,
        }),
      ),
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
      sessionTurnGovernance(input),
    ]);
  const session = await sessionLines;
  const attention = createOperatingAttentionReport({
    projectId: query.projectId,
    workstream: query.currentWorkstream,
    ...(query.workstreamProblem === null ? {} : { workstreamCoverage: "unavailable" as const }),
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
    workstreamProblem: query.workstreamProblem,
    repositoryRevision: repositorySnapshot.revision,
    worktreeHookLine: await outdatedWorktreeHookLine(repositoryHealth.outdatedWorktreeHooks),
    staleWorkstreamEntryCount: staleWorkstreamEntryCount(
      attention,
      query.currentWorkstream,
      query.workstreamFreshness,
    ),
  });
  // ADR-0538: exact anchors point at named skills, decisions, and nested instructions. A prompt is
  // partial evidence of scope, so anchors never narrow owner-rule selection.
  const anchors = extractTerminalFindAnchors(input.prompt, repositorySnapshot.files);
  const pointerLines = anchors.pointers.map((pointer) => ({
    kind: "pointer" as const,
    text: formatTerminalFindPointer(pointer),
  }));
  const instructions = await prepareTerminalInstructionPreamble({
    root: input.root,
    preamble,
    maximumBytes: 4096,
    prompt: input.prompt,
    turnLines: optionalTurnLines(pointerLines, session, governance, learned, query.work.lines),
    sourceSnapshotId,
    record: input.recordQuality ?? true,
  });
  // Only pointers that reached the context are selected; their bodies are never loaded here.
  const selectedPointers = anchors.pointers
    .filter((_, index) => instructions.shownLines.includes(pointerLines[index]!))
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
    ...preparedRepositoryCoordinates(repositorySnapshot),
    workstream,
    attention,
    ...(learned === null || learned.shows === null ? {} : { learnedNotice: learned.shows }),
    ...(session.summary === null ? {} : { summaryChange: session.summary }),
    ...(session.unlinked === null ? {} : { unlinkedDocuments: session.unlinked }),
    ...(session.turnEndUnread === null ? {} : { turnEndUnread: session.turnEndUnread }),
    ...(governance === null || governance.shows === null ? {} : { governance: governance.shows }),
    grounding: abstainedGrounding(requestDigest, query.queryProjection.receipt),
    durableInstruction: { ...IGNORED_DURABLE_INSTRUCTION, reasonIds: [...RETRIEVAL_ONLY] },
    selection:
      selected.length === 0
        ? { disposition: "query_projection_missing", selectedCount: 0 }
        : { disposition: "selected", selectedCount: selected.length },
  };
}

const RETRIEVAL_ONLY = ["unmanaged_terminal_retrieval_only"] as const;
const IGNORED_DURABLE_INSTRUCTION = { status: "ignored", ruleId: null, targetPath: null } as const;

/** A compact prompt retrieves nothing, so its grounding abstains with the projection's receipt. */
function abstainedGrounding(
  requestDigest: string,
  receipt: ReturnType<typeof createSearchQueryProjection>["receipt"],
): PreparedTerminalPromptContext["grounding"] {
  return {
    requestDigest,
    queryDigest: receipt.projectedQueryDigest,
    status: "abstain",
    workflowId: null,
    sourceClasses: [],
    subjectIds: [],
    retrievalQueries: [],
    providerIds: [],
    reasons: [...RETRIEVAL_ONLY],
    queryProjectionReceipt: receipt,
  };
}

/** The lines a turn is shown for its own session and agent. */
interface SessionTurnLines {
  /** ADR-0716: how the session's newest ended turn changed the summary set. */
  readonly summary: string | null;
  /** ADR-0716: documents the session's earlier turn left suspect. */
  readonly stillSuspect: readonly string[];
  /** ADR-1088: documents that turn left unlinked; told once. */
  readonly unlinked: DocumentUnlinkedLine | null;
  /** ADR-0716: what the session's turns left open could not be read. */
  readonly turnEndUnread: string | null;
  /** ADR-0744, the second step: the agent's repeats of a rule today, with their quotes. */
  readonly repeats: readonly string[];
}

async function sessionTurnLines(
  input: CompactTerminalPromptInput,
  checkout: string,
  now: Date,
): Promise<SessionTurnLines> {
  const repeats = ownerRuleRepeatPromptLines(input.root, input.workSession, now).catch(() => [
    OWNER_RULE_REPEATS_UNREAD,
  ]);
  const [{ summary, lines: stillSuspect, unlinked, unread }, repeatLines] = await Promise.all([
    freshnessDelta(input, checkout, now),
    repeats,
  ]);
  return { summary, stillSuspect, unlinked, turnEndUnread: unread, repeats: repeatLines };
}

/**
 * ADR-0552: this provider session's unshown check, or that the checks could not be read; none for a
 * context no session asked for.
 */
function sessionTurnGovernance(
  input: CompactTerminalPromptInput,
): Promise<RecordLine<NonNullable<ReturnType<typeof pendingTurnGovernance>>> | null> {
  const session = input.providerSessionId;
  return session === undefined
    ? Promise.resolve(null)
    : readTurnGovernance(input.root).then(
        (state) => {
          const digest = terminalProviderSessionDigest(input.provider, session);
          const check = pendingTurnGovernance(state, digest);
          return check === null ? null : { line: check.line, shows: check };
        },
        () => ({ line: TURN_GOVERNANCE_UNREAD, shows: null }),
      );
}

/** ADR-0716: the session's freshness delta, or none for a context no session asked for. */
function freshnessDelta(
  input: CompactTerminalPromptInput,
  checkout: string,
  now: Date,
): ReturnType<typeof freshnessTurnDelta> {
  return input.providerSessionId === undefined
    ? Promise.resolve(NO_FRESHNESS_TURN_DELTA)
    : freshnessTurnDelta({
        root: input.root,
        executionRoot: checkout,
        providerSessionId: input.providerSessionId,
        now,
      });
}

/**
 * ADR-0549: the prepared notice, unless an owner turn was already shown everything it covers. While
 * the cursor of what was shown cannot be opened, the turn is told so instead: showing the notice
 * would write a cursor over the one that is there.
 */
async function pendingLearnedNotice(
  root: string,
): Promise<RecordLine<LearnedNoticeShown & { line: string }> | null> {
  const notice = await readLearnedNotice(root);
  if (notice === null) return null;
  const cursor = await readLearnedNoticeCursor(root).catch(() => undefined);
  if (cursor === undefined) return { line: LEARNED_NOTICE_CURSOR_UNREAD, shows: null };
  const shown = unshownLearnedNotice(notice, cursor);
  const line = shown === null ? null : formatLearnedNotice(notice);
  return shown === null || line === null ? null : { line, shows: { ...shown, line } };
}

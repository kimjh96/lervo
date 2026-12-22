import { resolve } from "node:path";

import { lifecycleRepositorySnapshot } from "./terminal-lifecycle-snapshot.js";
import { openProjectStorage, type ProjectStorage } from "@lervo/project-storage";
import { gitHeadRevision } from "./terminal-repository-revision.js";
import {
  AGENT_MEMORY_EVENT_SCHEMA_VERSION,
  enqueueAgentMemoryTurn,
  enqueueTerminalSkillTurn,
  readRepositoryKnowledgeJobAdmission,
  terminalTranscriptPosition,
  type TranscriptPosition,
} from "@lervo/repository-knowledge-runtime";
import {
  canonicalJson,
  sha256,
  type TerminalIntegrationProvider,
} from "@lervo/repository-knowledge";

import {
  assertTerminalRepositoryRelativePath,
  newTerminalIdentifier,
  terminalEventDraft,
} from "./terminal-event-coordinates.js";
import type {
  ParsedTerminalHookInput,
  TerminalLifecycleInspection,
  UnmanagedTerminalCoordinates,
} from "./terminal-hook-contract.js";
import type { PreparedTerminalDocument } from "./terminal-prompt-context.js";
import {
  appendTerminalRepositoryChange,
  changedTerminalPaths,
  plannedTerminalRepositoryChange,
} from "./terminal-repository-change.js";
import { verifiedCurrentWorkstream } from "./workstream-services.js";

import {
  findLatestPreparedContext,
  preparedContextHint,
} from "./terminal-prepared-context-query.js";
import { selectedTerminalDocuments } from "./terminal-turn-selection.js";
import { observedTerminalReferences } from "./terminal-output-references.js";
import {
  closeTerminalTurn,
  openTurnTranscriptStart,
  sessionOpenTerminalTurn,
  type OpenTerminalTurn,
} from "./terminal-open-turns.js";
import { memorySessionAgent } from "./memory-session-agent.js";
import {
  turnFileSteps,
  turnLoaded,
  type TerminalTurnLoaded,
  type TurnFileSteps,
} from "./terminal-turn-reads.js";
import { turnQueryRuns, type TurnQueryRuns } from "./knowledge-query-answered.js";
import {
  knowledgeUseObservedEventSchemaVersion,
  turnKnowledgeLinkEventSchemaVersion,
} from "@lervo/event-contract";

/** A git commit ID, or null for a revision that names none, such as a content digest. */
function commitRevision(revision: string): string | null {
  return /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(revision) ? revision : null;
}

/** What `Stop` recorded of the closing turn, and what its later checks read from it. */
export interface ObservedTerminalTurn {
  eventId: string;
  referenceCount: number;
  selectedCount: number;
  pathMentionCount: number;
  knowledgeJobQueued: boolean;
  changedPaths: string[];
  /** Documents this turn selected or loaded, for the governance check. */
  consultedPaths: string[];
  /** The turn's own file reads and writes, in order, for the governance check (ADR-0852). */
  steps: TurnFileSteps;
  /** Whether the turn ran a knowledge query, for the governance check. */
  query: TurnQueryRuns;
}

export async function recordObservedTerminalTurn(input: {
  root: string;
  /** The checkout the turn worked on; a linked worktree differs from `root`. */
  executionRoot?: string;
  provider: TerminalIntegrationProvider;
  coordinates: UnmanagedTerminalCoordinates;
  hookInput: ParsedTerminalHookInput;
  lifecycle: TerminalLifecycleInspection;
  workspaceCheckpointEventId: string | null;
  occurredAt: string;
  /** The hook process's: it locates the launch records, never names the agent (ADR-0693). */
  environment: NodeJS.ProcessEnv;
}): Promise<ObservedTerminalTurn> {
  const hint = await preparedContextHint(input.root, input.coordinates, new Date(input.occurredAt));
  const storage = await openProjectStorage(input.root);
  let contextEventId: string | null = null;
  try {
    const context = findLatestPreparedContext(
      storage.events,
      input.coordinates,
      input.provider,
      hint,
    );
    if (context === null)
      throw new Error("No matching prepared terminal context exists for this provider turn.");
    contextEventId = context.eventId;
    const payload = context.payload as Record<string, unknown>;
    if (!Array.isArray(payload.loadedDocuments))
      throw new Error("Prepared terminal context evidence is incomplete.");
    const documents = payload.loadedDocuments as unknown as PreparedTerminalDocument[];
    for (const document of documents) assertTerminalRepositoryRelativePath(document.path);
    // Path mentions need a proven turn: an exact turn digest, or this session's open-turn marker
    // naming the same context. Otherwise a later prompt's selections could be matched to this
    // reply, so no path mention is recorded and the marker is left for its own turn.
    const marker = await sessionOpenTerminalTurn(
      input.root,
      input.coordinates.providerSessionDigest,
      new Date(input.occurredAt),
    );
    const proven =
      input.coordinates.providerTurnDigest !== null || marker?.contextEventId === context.eventId;
    if (!proven) contextEventId = null;
    const selected = proven ? selectedTerminalDocuments(storage.events, context) : [];
    const references = observedTerminalReferences({
      lastAssistantMessage: input.hookInput.lastAssistantMessage,
      loaded: documents,
      selected,
    });
    const pathMentionCount = references.filter(
      (reference) => reference.referenceKind === "path_mention",
    ).length;
    const checkout = input.executionRoot ?? input.root;
    // A linked worktree's branch changes are not the repository's: they record the turn's changed
    // paths but no repository change, so no knowledge job applies branch bytes to the main checkout.
    const linked = checkout !== input.root;
    const finalWorkstream = await verifiedCurrentWorkstream(storage, checkout);
    const referenceEventIds = references.map(() => newTerminalIdentifier("evt"));
    const turnEventId = newTerminalIdentifier("evt");
    const transcriptEnd = await terminalTranscriptPosition(
      input.provider,
      input.hookInput.transcriptPath,
    );
    // The HEAD lifecycle inspection's snapshot just read, instead of another `git` process.
    const inspectedCommits = lifecycleRepositorySnapshot(input.lifecycle, checkout)?.commits;
    const repositoryRevision =
      (inspectedCommits === undefined ? undefined : Object.values(inspectedCommits)[0]) ??
      (await gitHeadRevision(checkout));
    const ownMarker = marker?.contextEventId === context.eventId ? marker : null;
    const consultedPaths = [...new Set([...selected, ...documents].map((item) => item.path))];
    const steps = await stopTurnSteps(input, ownMarker, transcriptEnd, checkout, consultedPaths);
    const evidence = turnKnowledgeEvidence(input, storage, ownMarker, () =>
      turnLoaded(steps, selected, checkout),
    );
    const query = proven ? turnQueryRuns(storage, context) : "unknown";
    // ADR-0605: only a host that runs knowledge jobs receives one.
    const admission = await readRepositoryKnowledgeJobAdmission(input.root);
    let knowledgeJobQueued = false;
    const change = linked
      ? null
      : await plannedTerminalRepositoryChange({
          root: input.root,
          storage,
          contextPayload: payload,
          lifecycle: input.lifecycle,
          turnEventId,
          occurredAt: input.occurredAt,
        });
    storage.events.transact((transaction) => {
      references.forEach((document, index) =>
        transaction.append(
          terminalEventDraft({
            eventId: referenceEventIds[index]!,
            projectId: storage.manifest.projectId,
            coordinates: input.coordinates,
            provider: input.provider,
            type: "terminal.reference.observed",
            occurredAt: input.occurredAt,
            payload: {
              observationId: newTerminalIdentifier("tobs"),
              contextEventId: context.eventId,
              ...document,
              providerSessionDigest: input.coordinates.providerSessionDigest,
              providerTurnDigest: input.coordinates.providerTurnDigest,
            },
          }),
        ),
      );
      transaction.append(
        observedTurnDraft({
          input,
          projectId: storage.manifest.projectId,
          turnEventId,
          contextEventId: context.eventId,
          referenceEventIds,
          selectedCount: selected.length,
          pathMentionCount,
          finalWorkstream,
          ...evidence,
        }),
      );
      if (change !== null)
        knowledgeJobQueued = appendTerminalRepositoryChange(transaction, {
          projectId: storage.manifest.projectId,
          coordinates: input.coordinates,
          provider: input.provider,
          occurredAt: input.occurredAt,
          change,
          admission,
        });
    });
    await queueSettledTurn({
      input,
      writer: storage.writableEventSchemaVersion ?? 1,
      context: { eventId: context.eventId, occurredAt: context.occurredAt },
      turnEventId,
      repositoryRevision,
      ownMarker,
      end: transcriptEnd,
    });
    return {
      eventId: turnEventId,
      referenceCount: references.length,
      selectedCount: selected.length,
      pathMentionCount,
      knowledgeJobQueued,
      steps,
      query,
      consultedPaths,
      changedPaths: await changedTerminalPaths(
        checkout,
        payload,
        input.lifecycle,
        new Date(context.occurredAt),
      ),
    };
  } finally {
    if (contextEventId !== null)
      await closeTerminalTurn(
        input.root,
        input.coordinates.providerSessionDigest,
        contextEventId,
        new Date(input.occurredAt),
      );
    await storage.close();
  }
}

interface TurnKnowledgeEvidence {
  loaded: TerminalTurnLoaded | null;
  knowledgeLink: { sessionDigest: string; startSeq: number | null } | null;
}

/**
 * What the turn's record says of its knowledge, each part null below the schema that admits it. The
 * link (ADR-0897) is the digest the knowledge store keeps for the session, and where that store
 * stood at the turn's own prompt; a marker that is not this turn's own leaves the start unknown.
 */
function turnKnowledgeEvidence(
  input: Parameters<typeof recordObservedTerminalTurn>[0],
  storage: ProjectStorage,
  ownMarker: OpenTerminalTurn | null,
  loaded: () => TerminalTurnLoaded | null,
): TurnKnowledgeEvidence {
  const writer = storage.writableEventSchemaVersion ?? 1;
  return {
    loaded: writer < knowledgeUseObservedEventSchemaVersion ? null : loaded(),
    knowledgeLink:
      writer < turnKnowledgeLinkEventSchemaVersion
        ? null
        : {
            sessionDigest: sha256(input.hookInput.providerSessionId),
            startSeq: ownMarker?.knowledgeSeqAtPrompt ?? null,
          },
  };
}

/**
 * The closing turn's `terminal.turn.observed` draft, written at the newest schema a field it carries
 * needs: `knowledgeLink` (ADR-0897), then `loaded` (ADR-0852, section 5), else as before.
 */
function observedTurnDraft(
  turn: {
    input: Parameters<typeof recordObservedTerminalTurn>[0];
    projectId: string;
    turnEventId: string;
    contextEventId: string;
    referenceEventIds: readonly string[];
    selectedCount: number;
    pathMentionCount: number;
    finalWorkstream: Awaited<ReturnType<typeof verifiedCurrentWorkstream>>;
  } & TurnKnowledgeEvidence,
) {
  const draft = terminalEventDraft({
    eventId: turn.turnEventId,
    projectId: turn.projectId,
    coordinates: turn.input.coordinates,
    provider: turn.input.provider,
    type: "terminal.turn.observed",
    occurredAt: turn.input.occurredAt,
    payload: {
      observationId: newTerminalIdentifier("tobs"),
      contextEventId: turn.contextEventId,
      referenceEventIds: turn.referenceEventIds,
      referenceCount: turn.referenceEventIds.length,
      selectedCount: turn.selectedCount,
      pathMentionCount: turn.pathMentionCount,
      referenceTelemetry:
        typeof turn.input.hookInput.lastAssistantMessage === "string" ? "observed" : "unavailable",
      lifecycleStatus: turn.input.lifecycle.status,
      completionResult:
        turn.input.lifecycle.workspace?.binding.executionKind === "worker" &&
        turn.input.lifecycle.status === "action_required"
          ? "blocked"
          : "allowed",
      repositoryRevisionBefore: turn.input.lifecycle.repositoryChange.beforeRevision,
      repositoryRevisionAfter: turn.input.lifecycle.repositoryChange.afterRevision,
      repositoryChanged: turn.input.lifecycle.repositoryChange.changed,
      finalWorkstreamId: turn.finalWorkstream?.workstreamId ?? null,
      finalWorkstreamRevision: turn.finalWorkstream?.revision ?? null,
      finalWorkstreamSnapshotHash:
        turn.finalWorkstream === null ? null : sha256(`${canonicalJson(turn.finalWorkstream)}\n`),
      providerSessionDigest: turn.input.coordinates.providerSessionDigest,
      providerTurnDigest: turn.input.coordinates.providerTurnDigest,
      workspaceExecutionKind: turn.input.lifecycle.workspace?.binding.executionKind ?? null,
      workspaceId: turn.input.lifecycle.workspace?.binding.workspaceId ?? null,
      workspaceGeneration: turn.input.lifecycle.workspace?.binding.workspaceGeneration ?? null,
      workspaceRevision: turn.input.lifecycle.workspace?.binding.workspaceRevision ?? null,
      assignmentId: turn.input.lifecycle.workspace?.binding.assignmentId ?? null,
      leaseGeneration: turn.input.lifecycle.workspace?.binding.leaseGeneration ?? null,
      writerSessionId: turn.input.lifecycle.workspace?.binding.writerSessionId ?? null,
      workspaceCheckpointEventId: turn.input.workspaceCheckpointEventId,
      ...(turn.loaded === null ? {} : { loaded: turn.loaded }),
      ...(turn.knowledgeLink === null ? {} : { knowledgeLink: turn.knowledgeLink }),
    },
  });
  if (turn.knowledgeLink !== null)
    return { ...draft, schemaVersion: turnKnowledgeLinkEventSchemaVersion };
  return turn.loaded === null
    ? draft
    : { ...draft, schemaVersion: knowledgeUseObservedEventSchemaVersion };
}

/**
 * What the closing turn read and wrote (ADR-0852, section 5, as ADR-0874 amends it), from the same
 * transcript range its skill and memory capture read: its own prompt's start to the `Stop`'s end. A
 * consulted source, repository-relative, counts as read when a call showed the model its text.
 */
async function stopTurnSteps(
  input: Parameters<typeof recordObservedTerminalTurn>[0],
  ownMarker: OpenTerminalTurn | null,
  end: TranscriptPosition | null,
  checkout: string,
  consultedPaths: readonly string[],
): Promise<TurnFileSteps> {
  const start =
    ownMarker === null
      ? null
      : openTurnTranscriptStart(ownMarker, end, input.hookInput.transcriptPath);
  return await turnFileSteps({
    provider: input.provider,
    start,
    end,
    workingDirectory: checkout,
    sources: consultedPaths.map((path) => resolve(checkout, path)),
  });
}

/**
 * Queues a settled turn for the resident: its skill observation, and for an agent session once the
 * writer records memory, its ADR-0693 memory capture. Both read the same transcript range; a
 * session whose launch record names no agent, such as the owner's own terminal, queues no memory.
 */
async function queueSettledTurn(turn: {
  input: Parameters<typeof recordObservedTerminalTurn>[0];
  writer: number;
  context: { eventId: string; occurredAt: string };
  turnEventId: string;
  repositoryRevision: string | null;
  /** The open-turn marker only when it is proven to be this turn's own prompt's. */
  ownMarker: OpenTerminalTurn | null;
  end: TranscriptPosition | null;
}): Promise<void> {
  const { input, ownMarker } = turn;
  // The transcript range and the knowledge delivery read start at this turn's own prompt only.
  const start =
    ownMarker === null
      ? null
      : openTurnTranscriptStart(ownMarker, turn.end, input.hookInput.transcriptPath);
  await enqueueTerminalSkillTurn(input.root, {
    provider: input.provider,
    providerSessionDigest: input.coordinates.providerSessionDigest,
    providerTurnDigest: input.coordinates.providerTurnDigest,
    contextEventId: turn.context.eventId,
    turnEventId: turn.turnEventId,
    repositoryRevision: turn.repositoryRevision,
    start,
    end: turn.end,
    enqueuedAt: input.occurredAt,
  });
  if (turn.writer < AGENT_MEMORY_EVENT_SCHEMA_VERSION) return;
  const agent = await memorySessionAgent({
    root: input.root,
    provider: input.provider,
    providerSessionId: input.hookInput.providerSessionId,
    occasion: "capture",
    occurredAt: input.occurredAt,
    environment: input.environment,
  });
  if (agent === null) return;
  await enqueueAgentMemoryTurn(input.root, {
    agentId: agent.agentId,
    workspaceId: agent.conversationId,
    provider: input.provider,
    providerSessionDigest: input.coordinates.providerSessionDigest,
    knowledgeSessionDigest: sha256(input.hookInput.providerSessionId),
    contextEventId: turn.context.eventId,
    knowledgeSeqAtPrompt: ownMarker?.knowledgeSeqAtPrompt ?? null,
    start,
    end: turn.end,
    startedAt: turn.context.occurredAt,
    enqueuedAt: input.occurredAt,
    revisionBefore: commitRevision(input.lifecycle.repositoryChange.beforeRevision),
    revisionAfter: commitRevision(input.lifecycle.repositoryChange.afterRevision),
  });
}

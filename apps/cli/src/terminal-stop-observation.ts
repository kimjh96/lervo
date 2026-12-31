import { resolve } from "node:path";

import { writerEventSchemaVersion } from "@lervo/event-contract";
import { lifecycleRepositorySnapshot } from "./terminal-lifecycle-snapshot.js";
import { openProjectStorage } from "@lervo/project-storage";
import { gitHeadRevision } from "./terminal-repository-revision.js";
import {
  AGENT_MEMORY_EVENT_SCHEMA_VERSION,
  enqueueAgentMemoryTurn,
  enqueueTerminalSkillTurn,
  readRepositoryKnowledgeJobAdmission,
  terminalTranscriptPosition,
  type TranscriptPosition,
} from "@lervo/repository-knowledge-runtime";
import { sha256 } from "@lervo/repository-knowledge";
import type { EventEnvelope } from "@lervo/schemas";

import {
  assertTerminalRepositoryRelativePath,
  newTerminalIdentifier,
} from "./terminal-event-coordinates.js";
import type { PreparedTerminalDocument } from "./terminal-prompt-context.js";
import {
  appendTerminalRepositoryChange,
  plannedTerminalRepositoryChange,
} from "./terminal-repository-change.js";
import {
  checkoutRoots,
  stoppedTurnChanges,
  stoppedTurnCheckouts,
  type TurnChanges,
} from "./terminal-turn-changes.js";
import { inspectRecordedWorkstream } from "./workstream-first-history.js";

import { settledTerminalTurnEventId } from "./terminal-turn-settlement.js";
import { selectedTerminalDocuments } from "./terminal-turn-selection.js";
import { observedTerminalReferences } from "./terminal-output-references.js";
import {
  closeTerminalTurn,
  sessionOpenTerminalTurn,
  type OpenTerminalTurn,
} from "./terminal-open-turns.js";
import { createdTranscriptStart } from "./transcript-own-start.js";
import { openTurnTranscriptStart } from "./terminal-turn-start.js";
import { memorySessionAgent } from "./memory-session-agent.js";
import { turnFileSteps, turnLoaded, type TurnFileSteps } from "./terminal-turn-reads.js";
import { turnQueryRuns, type TurnQueryRuns } from "./knowledge-query-answered.js";
import {
  observedReferenceDraft,
  observedTurnDraft,
  turnKnowledgeEvidence,
  type StoppedTerminalTurn,
} from "./terminal-observed-turn-record.js";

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
  /** What the turn wrote in each checkout it worked in, for the checks that follow. */
  changes: TurnChanges;
  /** Documents this turn selected or loaded, for the governance check. */
  consultedPaths: string[];
  /** The turn's own file reads and writes, in order, for the governance check (ADR-0852). */
  steps: TurnFileSteps;
  /** Whether the turn ran a knowledge query, for the governance check. */
  query: TurnQueryRuns;
}

/**
 * Records the turn of `input.contextEventId`, which the `Stop` named when it was called: a prompt
 * recorded since is the next turn's, and its marker stays (pli_80dccf2d). Null, and nothing is
 * recorded, when that prompt already settled this turn (ADR-0669).
 */
export async function recordObservedTerminalTurn(
  input: StoppedTerminalTurn,
): Promise<ObservedTerminalTurn | null> {
  const storage = await openProjectStorage(input.root);
  let contextEventId: string | null = null;
  try {
    const context = storage.events.get(input.contextEventId);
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
    const checkouts = await checkoutsOfStoppedTurn(input, context);
    // The lifecycle inspection names a workstream problem; the turn is recorded all the same.
    const { snapshot: finalWorkstream } = await inspectRecordedWorkstream(storage, checkout);
    const referenceEventIds = references.map(() => newTerminalIdentifier("evt"));
    const turnEventId = newTerminalIdentifier("evt");
    const transcriptEnd = await terminalTranscriptPosition(
      input.provider,
      input.hookInput.transcriptPath,
    );
    const repositoryRevision = await stoppedTurnRevision(input, checkout);
    const ownMarker = marker?.contextEventId === context.eventId ? marker : null;
    const consultedPaths = [...new Set([...selected, ...documents].map((item) => item.path))];
    const changes = stoppedTurnChanges(checkouts, input.lifecycle, new Date(context.occurredAt));
    const steps = await stopTurnSteps(
      input,
      ownMarker,
      transcriptEnd,
      checkout,
      checkoutRoots(checkouts).flatMap((root) => consultedPaths.map((path) => resolve(root, path))),
      changes,
    );
    const evidence = turnKnowledgeEvidence(input, storage, ownMarker, () =>
      turnLoaded(steps, selected, checkout),
    );
    const query = proven ? turnQueryRuns(storage, context) : "unknown";
    // ADR-0605: only a host that runs knowledge jobs receives one.
    const admission = await readRepositoryKnowledgeJobAdmission(input.root);
    let knowledgeJobQueued = false;
    const change = await plannedTerminalRepositoryChange({
      root: input.root,
      endedIn: checkout,
      storage,
      contextPayload: payload,
      lifecycle: input.lifecycle,
      turnEventId,
      occurredAt: input.occurredAt,
    });
    const settled = settledTerminalTurnEventId(context.eventId);
    const recorded = storage.events.transact((transaction) => {
      // Read under the write lock: the settlement worker records the same turn beside this Stop.
      if (storage.events.get(settled) !== null) return false;
      references.forEach((reference, index) =>
        transaction.append(
          observedReferenceDraft({
            input,
            projectId: storage.manifest.projectId,
            contextEventId: context.eventId,
            eventId: referenceEventIds[index]!,
            reference,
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
      return true;
    });
    if (!recorded) return null;
    await queueSettledTurn({
      input,
      writer: writerEventSchemaVersion(storage.writableEventSchemaVersion),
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
      changes: await changes,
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

/** The HEAD lifecycle inspection's snapshot just read, or else what a `git` process answers. */
async function stoppedTurnRevision(input: StoppedTerminalTurn, checkout: string) {
  const inspectedCommits = lifecycleRepositorySnapshot(input.lifecycle, checkout)?.commits;
  return (
    (inspectedCommits === undefined ? undefined : Object.values(inspectedCommits)[0]) ??
    (await gitHeadRevision(checkout))
  );
}

/** The checkouts the closing turn worked in, found from its prepared context (ADR-0913). */
function checkoutsOfStoppedTurn(
  input: StoppedTerminalTurn,
  context: EventEnvelope,
): ReturnType<typeof stoppedTurnCheckouts> {
  return stoppedTurnCheckouts({
    executionRoot: input.executionRoot ?? input.root,
    evidenceRoot: input.root,
    terminalSessionDigest: input.coordinates.providerSessionDigest,
    observationId: String((context.payload as Record<string, unknown>).observationId),
    turnStartedAt: new Date(context.occurredAt),
  });
}

/**
 * What the closing turn read and wrote (ADR-0852, section 5, as ADR-0874 amends it), from the same
 * transcript range its skill and memory capture read: its own prompt's start to the `Stop`'s end. A
 * source, the absolute path of a consulted document in a checkout of the turn, counts as read when
 * a call showed the model its text. The turn is recorded even when its changes cannot be read: the
 * steps then look for no part that names one, and the caller fails with the reason afterwards.
 */
async function stopTurnSteps(
  input: StoppedTerminalTurn,
  ownMarker: OpenTerminalTurn | null,
  end: TranscriptPosition | null,
  checkout: string,
  sources: readonly string[],
  changes: Promise<TurnChanges>,
): Promise<TurnFileSteps> {
  const start = ownMarker === null ? null : await ownTurnStart(input, ownMarker, end);
  return await turnFileSteps({
    provider: input.provider,
    start,
    end,
    workingDirectory: checkout,
    sources,
    changed: await changes.then(
      ({ told }) => told.flatMap((change) => change.paths),
      () => [],
    ),
  });
}

/** Where the closing turn starts in its transcript ({@link openTurnTranscriptStart}). */
async function ownTurnStart(
  { provider, hookInput: { transcriptPath } }: StoppedTerminalTurn,
  marker: OpenTerminalTurn,
  end: TranscriptPosition | null,
): Promise<TranscriptPosition | null> {
  const created = await createdTranscriptStart(provider, marker, transcriptPath);
  return openTurnTranscriptStart(provider, marker, end, transcriptPath, created);
}

/**
 * Queues a settled turn for the resident: its skill observation, and for an agent session once the
 * writer records memory, its ADR-0693 memory capture. Both read the same transcript range; a
 * session whose launch record names no agent, such as the owner's own terminal, queues no memory.
 */
async function queueSettledTurn(turn: {
  input: StoppedTerminalTurn;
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
  const start = ownMarker === null ? null : await ownTurnStart(input, ownMarker, turn.end);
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

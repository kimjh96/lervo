import type { ProjectStorage } from "@lervo/project-storage";
import {
  knowledgeUseObservedEventSchemaVersion,
  turnKnowledgeLinkEventSchemaVersion,
  writerEventSchemaVersion,
} from "@lervo/event-contract";
import {
  canonicalJson,
  sha256,
  type TerminalIntegrationProvider,
} from "@lervo/repository-knowledge";

import { newTerminalIdentifier, terminalEventDraft } from "./terminal-event-coordinates.js";
import type {
  ParsedTerminalHookInput,
  TerminalLifecycleInspection,
  UnmanagedTerminalCoordinates,
} from "./terminal-hook-contract.js";
import type { OpenTerminalTurn } from "./terminal-open-turns.js";
import type { observedTerminalReferences } from "./terminal-output-references.js";
import {
  writableTurnKnowledgeLink,
  type TurnKnowledgeLink,
} from "./terminal-turn-knowledge-link.js";
import type { TerminalTurnLoaded } from "./terminal-turn-reads.js";
import type { verifiedCurrentWorkstream } from "./workstream-services.js";

/** A turn as its `Stop` hook hands it over to be recorded. */
export interface StoppedTerminalTurn {
  root: string;
  /** The checkout the turn worked on; a linked worktree differs from `root`. */
  executionRoot?: string;
  provider: TerminalIntegrationProvider;
  coordinates: UnmanagedTerminalCoordinates;
  hookInput: ParsedTerminalHookInput;
  lifecycle: TerminalLifecycleInspection;
  workspaceCheckpointEventId: string | null;
  /** The prepared context of the turn this `Stop` ends, found when it was called. */
  contextEventId: string;
  occurredAt: string;
  /** The hook process's: it locates the launch records, never names the agent (ADR-0693). */
  environment: NodeJS.ProcessEnv;
}

interface TurnKnowledgeEvidence {
  loaded: TerminalTurnLoaded | null;
  knowledgeLink: TurnKnowledgeLink | null;
}

/**
 * What the turn's record says of its knowledge, each part null below the schema that admits it. The
 * link (ADR-0898) is the digest the knowledge store keeps for the session, and where that store
 * stood at the turn's own prompt; a marker that is not this turn's own leaves the start unknown.
 */
export function turnKnowledgeEvidence(
  input: StoppedTerminalTurn,
  storage: ProjectStorage,
  ownMarker: OpenTerminalTurn | null,
  loaded: () => TerminalTurnLoaded | null,
): TurnKnowledgeEvidence {
  const writer = writerEventSchemaVersion(storage.writableEventSchemaVersion);
  return {
    loaded: writer < knowledgeUseObservedEventSchemaVersion ? null : loaded(),
    knowledgeLink: writableTurnKnowledgeLink(
      {
        sessionDigest: sha256(input.hookInput.providerSessionId),
        startSeq: ownMarker?.knowledgeSeqAtPrompt ?? null,
      },
      writer,
    ),
  };
}

/** The `terminal.reference.observed` draft of one source the closing turn's reply refers to. */
export function observedReferenceDraft(turn: {
  input: StoppedTerminalTurn;
  projectId: string;
  contextEventId: string;
  eventId: string;
  reference: ReturnType<typeof observedTerminalReferences>[number];
}) {
  const { coordinates, provider, occurredAt } = turn.input;
  return terminalEventDraft({
    eventId: turn.eventId,
    projectId: turn.projectId,
    coordinates,
    provider,
    type: "terminal.reference.observed",
    occurredAt,
    payload: {
      observationId: newTerminalIdentifier("tobs"),
      contextEventId: turn.contextEventId,
      ...turn.reference,
      providerSessionDigest: coordinates.providerSessionDigest,
      providerTurnDigest: coordinates.providerTurnDigest,
    },
  });
}

/**
 * The closing turn's `terminal.turn.observed` draft, written at the newest schema a field it carries
 * needs: `knowledgeLink` (ADR-0898), then `loaded` (ADR-0852, section 5), else as before.
 */
export function observedTurnDraft(
  turn: {
    input: StoppedTerminalTurn;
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

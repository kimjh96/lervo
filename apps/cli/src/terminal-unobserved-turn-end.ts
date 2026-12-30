// ADR-0669: a prepared turn that ended without a Stop and without a snapshot of its end. It ended
// at a cached-base prompt, or its session never returned and it expired. Lervo records how it
// ended and that its repository change was not observed, never a change it guessed.
import {
  turnKnowledgeLinkEventSchemaVersion,
  unobservedTurnEventSchemaVersion,
  writerEventSchemaVersion,
} from "@lervo/event-contract";
import type { ProjectStorage } from "@lervo/project-storage";
import { sha256, type TerminalIntegrationProvider } from "@lervo/repository-knowledge";
import type { EventEnvelope } from "@lervo/schemas";
import type { EventStoreTransaction } from "@lervo/storage-contract";

import { terminalEventDraft } from "./terminal-event-coordinates.js";
import {
  writableTurnKnowledgeLink,
  type TurnKnowledgeLink,
} from "./terminal-turn-knowledge-link.js";
import { settledTerminalTurnEventId } from "./terminal-turn-settlement.js";
import { selectedTerminalDocuments } from "./terminal-turn-selection.js";

const OBSERVED_PAGE = 200;

/**
 * Whether a `terminal.turn.observed` after `context` already cites it, as a Stop's would; one read
 * before through `readSeq` looks only at what was recorded since.
 */
export function terminalTurnAlreadyObserved(
  storage: Pick<ProjectStorage, "events">,
  context: EventEnvelope,
  readSeq = context.seq,
): boolean {
  let afterSeq = readSeq;
  for (;;) {
    const page = storage.events.list({
      types: ["terminal.turn.observed"],
      afterSeq,
      limit: OBSERVED_PAGE,
    });
    if (
      page.some(
        (event) => (event.payload as Record<string, unknown>).contextEventId === context.eventId,
      )
    )
      return true;
    if (page.length < OBSERVED_PAGE) return false;
    afterSeq = page.at(-1)!.seq;
  }
}

/** How an unobserved turn ended, and why its change is unobserved. */
export type UnobservedTerminalTurnEnd =
  | { ending: "next_prompt"; reason: "cached_base_boundary" }
  | { ending: "expired"; reason: "no_end_snapshot" };

/**
 * Appends the turn record of `contextEventId` inside `transaction`, unless the context is gone or
 * the turn already has a record. The ID is the one every settlement of the turn uses, and the
 * payload reads only the context, its selections, and its marker's link, so every path records the
 * same turn once.
 */
export function appendUnobservedTerminalTurnEnd(
  storage: Pick<ProjectStorage, "events" | "manifest" | "writableEventSchemaVersion">,
  transaction: EventStoreTransaction,
  input: {
    provider: TerminalIntegrationProvider;
    providerSessionDigest: string;
    contextEventId: string;
    end: UnobservedTerminalTurnEnd;
    /** Where the turn's knowledge deliveries are, as its marker holds it; null when it does not. */
    knowledgeLink: TurnKnowledgeLink | null;
    occurredAt: string;
  },
): boolean {
  const eventId = settledTerminalTurnEventId(input.contextEventId);
  const context = storage.events.get(input.contextEventId);
  if (
    context === null ||
    context.type !== "terminal.context.prepared" ||
    storage.events.get(eventId) !== null ||
    terminalTurnAlreadyObserved(storage, context)
  )
    return false;
  const payload = context.payload as Record<string, unknown>;
  const providerTurnDigest =
    typeof payload.providerTurnDigest === "string" ? payload.providerTurnDigest : null;
  const knowledgeLink = writableTurnKnowledgeLink(
    input.knowledgeLink,
    writerEventSchemaVersion(storage.writableEventSchemaVersion),
  );
  const field = (name: string) => payload[name] ?? null;
  const draft = terminalEventDraft({
    eventId,
    projectId: storage.manifest.projectId,
    coordinates: {
      runId: context.runId,
      sessionId: context.sessionId,
      providerSessionDigest: input.providerSessionDigest,
      providerTurnDigest,
    },
    provider: input.provider,
    type: "terminal.turn.observed",
    occurredAt: input.occurredAt,
    payload: {
      observationId: `tobs_${sha256(eventId).slice("sha256:".length, "sha256:".length + 32)}`,
      contextEventId: context.eventId,
      referenceEventIds: [],
      referenceCount: 0,
      selectedCount: selectedTerminalDocuments(storage.events, context).length,
      pathMentionCount: 0,
      referenceTelemetry: "unavailable",
      lifecycleStatus: "not_inspected",
      completionResult: "not_checked",
      ending: input.end.ending,
      repositoryObservation: "unobserved",
      repositoryUnobservedReason: input.end.reason,
      providerSessionDigest: input.providerSessionDigest,
      providerTurnDigest,
      workspaceExecutionKind: field("workspaceExecutionKind"),
      workspaceId: field("workspaceId"),
      workspaceGeneration: field("workspaceGeneration"),
      workspaceRevision: field("workspaceRevision"),
      assignmentId: field("assignmentId"),
      leaseGeneration: field("leaseGeneration"),
      writerSessionId: field("writerSessionId"),
      workspaceCheckpointEventId: null,
      ...(knowledgeLink === null ? {} : { knowledgeLink }),
    },
  });
  transaction.append(
    knowledgeLink === null
      ? { ...draft, schemaVersion: unobservedTurnEventSchemaVersion }
      : { ...draft, schemaVersion: turnKnowledgeLinkEventSchemaVersion },
  );
  return true;
}

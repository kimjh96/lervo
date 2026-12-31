// Every `lervo knowledge query` run, whatever it came to (ADR-0852, section 5). A query that
// returned nothing, ran out of its budget, or failed was recorded nowhere, so how often agents
// queried and what they got could be neither confirmed nor refuted. The run is recorded with a
// digest of its purpose, never the sentence, beside the `agent_query` selections of ADR-0541.
import { randomUUID } from "node:crypto";

import {
  knowledgeUseObservedEventSchemaVersion,
  writerEventSchemaVersion,
} from "@lervo/event-contract";
import { openExistingProjectStorage, type ProjectStorage } from "@lervo/project-storage";
import { sha256 } from "@lervo/repository-knowledge";

import { errorCode } from "./command-error-output.js";
import type { KnowledgeQueryRetrieval } from "./knowledge-query-retrieval.js";
import { TERMINAL_OBSERVATION_POLICY_VERSION } from "./terminal-event-coordinates.js";
import { openTurnCoordinates, type OpenTerminalTurn } from "./terminal-open-turns.js";

/** What one query run came to, as `knowledge.query.answered` records it. */
export type KnowledgeQueryRunOutcome =
  | { outcome: "answered"; sourceCount: number; failureCode: null }
  | { outcome: "no_sources" | "context_budget_exceeded"; sourceCount: 0; failureCode: null }
  | { outcome: "failed"; sourceCount: 0; failureCode: string };

/** The code of a failure a recorded run may name, kept distinct and lower-case. */
const RECORDABLE_CODE = /^[a-z][a-z0-9_]{0,95}$/u;

function failed(code: string): KnowledgeQueryRunOutcome {
  const normalized = code
    .toLowerCase()
    .replace(/[^a-z0-9_]/gu, "_")
    .slice(0, 96);
  return {
    outcome: "failed",
    sourceCount: 0,
    failureCode: RECORDABLE_CODE.test(normalized) ? normalized : `code_${normalized}`.slice(0, 96),
  };
}

/** The outcome of a retrieval that finished or stopped with a fixed code. */
export function retrievalOutcome(retrieval: KnowledgeQueryRetrieval): KnowledgeQueryRunOutcome {
  if (retrieval.status === "completed")
    return retrieval.result.hits.length > 0
      ? { outcome: "answered", sourceCount: retrieval.result.hits.length, failureCode: null }
      : { outcome: "no_sources", sourceCount: 0, failureCode: null };
  return retrieval.reasonCode === "context_budget_exceeded"
    ? { outcome: "context_budget_exceeded", sourceCount: 0, failureCode: null }
    : failed(retrieval.reasonCode);
}

/** The outcome of a run that failed after its arguments were accepted. */
export function failedQueryOutcome(error: unknown): KnowledgeQueryRunOutcome {
  return failed(errorCode(error));
}

/**
 * Records one query run in `root`'s event store. A run inside an open provider turn names that
 * turn as the query found it at its start; any other run names no session and is recorded as the
 * user's. `below_writer` when the store writes below schema 28, which no earlier reader reads, and
 * `no_store` when the project never made one, since a query makes none; otherwise `recorded`, or
 * the code of why it could not be.
 */
export async function recordKnowledgeQueryAnswered(input: {
  root: string;
  turn: OpenTerminalTurn | null;
  purpose: string;
  outcome: KnowledgeQueryRunOutcome;
  durationMs: number;
  occurredAt: string;
}): Promise<
  { status: "recorded" | "below_writer" | "no_store" } | { status: "failed"; code: string }
> {
  try {
    const storage = await openExistingProjectStorage(input.root);
    if (storage === null) return { status: "no_store" };
    try {
      if (
        writerEventSchemaVersion(storage.writableEventSchemaVersion) <
        knowledgeUseObservedEventSchemaVersion
      )
        return { status: "below_writer" };
      const payload = {
        providerSessionDigest: input.turn?.providerSessionDigest ?? null,
        providerTurnDigest: input.turn?.providerTurnDigest ?? null,
        contextEventId: input.turn?.contextEventId ?? null,
        purposeDigest: sha256(input.purpose),
        ...input.outcome,
        durationMs: Math.max(0, Math.round(input.durationMs)),
      };
      const identity = randomUUID().replaceAll("-", "");
      const coordinates =
        input.turn === null
          ? { runId: `run_${identity}`, sessionId: `ses_${identity}` }
          : openTurnCoordinates(input.turn);
      storage.events.append({
        eventId: `evt_${identity}`,
        projectId: storage.manifest.projectId,
        runId: coordinates.runId,
        sessionId: coordinates.sessionId,
        type: "knowledge.query.answered",
        occurredAt: input.occurredAt,
        actor:
          input.turn === null ? { kind: "user" } : { kind: "agent", provider: input.turn.provider },
        schemaVersion: knowledgeUseObservedEventSchemaVersion,
        policyVersion: TERMINAL_OBSERVATION_POLICY_VERSION,
        payload,
      });
      return { status: "recorded" };
    } finally {
      await storage.close();
    }
  } catch (error) {
    return { status: "failed", code: errorCode(error) };
  }
}

/** Whether a turn ran `lervo knowledge query`; `unknown` when its runs were not recorded. */
export type TurnQueryRuns = "ran" | "none" | "unknown";

/** The runs a Stop reads after its turn's prepared context; a turn with more stays unknown. */
const TURN_QUERY_RUNS = 1000;

/**
 * Whether the turn of `context` ran a query, from the runs recorded after it in its run. Only a
 * store that writes schema 28 records runs, so below it every turn's runs are unknown.
 */
export function turnQueryRuns(
  storage: Pick<ProjectStorage, "events" | "writableEventSchemaVersion">,
  context: { eventId: string; runId: string; seq: number },
): TurnQueryRuns {
  if (
    writerEventSchemaVersion(storage.writableEventSchemaVersion) <
    knowledgeUseObservedEventSchemaVersion
  )
    return "unknown";
  const runs = storage.events.list({
    runId: context.runId,
    afterSeq: context.seq,
    types: ["knowledge.query.answered"],
    limit: TURN_QUERY_RUNS,
  });
  if (runs.some((event) => event.payload.contextEventId === context.eventId)) return "ran";
  return runs.length === TURN_QUERY_RUNS ? "unknown" : "none";
}

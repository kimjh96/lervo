import { resolve } from "node:path";

import type { RepositorySnapshot } from "@lervo/orchestrator";
import type { ProjectStorage } from "@lervo/project-storage";
import type { EventEnvelope } from "@lervo/schemas";

import { turnQueryRuns } from "./knowledge-query-answered.js";
import { turnChangedPaths } from "./terminal-repository-change.js";
import { turnFileSteps } from "./terminal-turn-reads.js";
import { selectedTerminalDocuments } from "./terminal-turn-selection.js";
import type { TerminalTurnSettlementRequest } from "./terminal-turn-settlement.js";
import { recordTurnGovernance } from "./turn-governance.js";

/**
 * The turn's own changed paths as it ended at `endedAt`, for its check (ADR-0862). They are read
 * before the turn is recorded and kept in its request, because the next turn may already have
 * changed the checkout, and the snapshots may be gone by a retry.
 */
export function settledTurnChangedPaths(input: {
  request: TerminalTurnSettlementRequest;
  context: EventEnvelope;
  before: RepositorySnapshot;
  after: RepositorySnapshot;
  endedAt: Date;
}): Promise<string[]> {
  const { request, context, before, after, endedAt } = input;
  return turnChangedPaths({
    root: request.executionRoot,
    before,
    after,
    turnStartedAt: new Date(context.occurredAt),
    end: { head: Object.values(after.commits ?? {})[0] ?? null, at: endedAt },
  });
}

/**
 * The governance check a settled turn owes, from what a Stop reads: the turn's own paths, the canon
 * it consulted, its transcript range, and its query runs. It throws when it cannot record, so the
 * settlement is retried and its failure is kept; a retry records nothing twice.
 */
export async function recordSettledTurnGovernance(input: {
  root: string;
  storage: ProjectStorage;
  request: TerminalTurnSettlementRequest;
  context: EventEnvelope;
  changedPaths: readonly string[];
}): Promise<void> {
  const { request, context, changedPaths } = input;
  const checkout = request.executionRoot;
  const payload = context.payload as Record<string, unknown>;
  const loaded = (payload.loadedDocuments ?? []) as readonly { readonly path: string }[];
  const consulted = [
    ...new Set(
      [...selectedTerminalDocuments(input.storage.events, context), ...loaded].map(
        (document) => document.path,
      ),
    ),
  ];
  await recordTurnGovernance({
    root: input.root,
    session: request.providerSessionDigest,
    turnKey: context.eventId,
    changedPaths,
    selectedPaths: consulted,
    steps: await turnFileSteps({
      provider: request.provider,
      start: request.transcriptStart,
      end: request.transcriptEnd,
      workingDirectory: checkout,
      sources: consulted.map((path) => resolve(checkout, path)),
    }),
    query: turnQueryRuns(input.storage, context),
    checkout,
    at: request.requestedAt,
  });
}

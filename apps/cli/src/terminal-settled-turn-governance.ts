import { resolve } from "node:path";

import type { RepositorySnapshot } from "@lervo/orchestrator";
import type { ProjectStorage } from "@lervo/project-storage";
import type { EventEnvelope } from "@lervo/schemas";

import { turnQueryRuns } from "./knowledge-query-answered.js";
import { turnChangedPaths } from "./terminal-repository-change.js";
import { turnFileSteps } from "./terminal-turn-reads.js";
import { selectedTerminalDocuments } from "./terminal-turn-selection.js";
import type { UntoldCheckout } from "./terminal-turn-changes.js";
import type { OwedTurnCheck, TerminalTurnSettlementRequest } from "./terminal-turn-settlement.js";
import { recordTurnGovernance } from "./turn-governance.js";

/**
 * The check the turn owes as it ended at `endedAt` (ADR-0862), or null when it changed nothing. It is
 * read before the turn is recorded and kept in its request, because the next turn may already have
 * changed the checkout, and the snapshots may be gone by a retry. `untold` names the turn's other
 * checkouts; a changed one without both snapshots joins them, since its paths cannot be told.
 */
export async function owedTurnCheck(input: {
  request: TerminalTurnSettlementRequest;
  context: EventEnvelope;
  before: RepositorySnapshot | null;
  after: RepositorySnapshot | null;
  changed: boolean;
  endedAt: Date;
  untold: readonly UntoldCheckout[];
}): Promise<OwedTurnCheck | null> {
  const { request, context, before, after, changed, endedAt } = input;
  const checkout = request.executionRoot;
  if (changed && (before === null || after === null)) {
    const elsewhere = input.untold.filter((entry) => entry.checkout !== checkout);
    return {
      changedPaths: [],
      checkout,
      untold: [...elsewhere, { checkout, reason: "store_unavailable" }],
    };
  }
  if (!changed && input.untold.length === 0) return null;
  const changedPaths =
    changed && before !== null && after !== null
      ? await turnChangedPaths({
          root: checkout,
          before,
          after,
          turnStartedAt: new Date(context.occurredAt),
          end: {
            head: Object.values(after.commits ?? {})[0] ?? null,
            mergeHeads: after.mergeHeads ?? [],
            at: endedAt,
          },
        })
      : [];
  return { changedPaths, checkout, untold: input.untold };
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
  owedCheck: OwedTurnCheck;
}): Promise<void> {
  const { request, context, owedCheck } = input;
  const checkout = owedCheck.checkout ?? request.executionRoot;
  const untold = owedCheck.untold ?? [];
  // A checkout whose changes are untold holds no told paths, not a told empty list.
  const told = untold.some((entry) => entry.checkout === checkout)
    ? []
    : [{ checkout, paths: owedCheck.changedPaths }];
  const checkouts = [...told, ...untold].map((entry) => entry.checkout);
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
    changes: { told, untold },
    selectedPaths: consulted,
    steps: await turnFileSteps({
      provider: request.provider,
      start: request.transcriptStart,
      end: request.transcriptEnd,
      workingDirectory: checkout,
      sources: checkouts.flatMap((root) => consulted.map((path) => resolve(root, path))),
      changed: told.flatMap((change) => change.paths),
    }),
    query: turnQueryRuns(input.storage, context),
    at: request.requestedAt,
  });
}

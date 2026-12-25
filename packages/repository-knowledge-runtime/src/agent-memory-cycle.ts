import { openKnowledgeStoreStorage, type KnowledgeStoreStorage } from "@lervo/project-storage";

import { checkAgentMemoryAnchors } from "./agent-memory-anchor-cycle.js";
import { checkAgentMemoryAgainstCanon, type AgentMemoryCanonEnd } from "./agent-memory-canon.js";
import { createAgentMemoryEvidenceCheck } from "./agent-memory-evidence.js";
import { failedChecksUnread, keepFailedChecks } from "./agent-memory-failed-checks.js";
import { readReachedItems, settleTurnEffects } from "./agent-memory-effects.js";
import { listAgentMemoryTurns, removeAgentMemoryTurn } from "./agent-memory-queue.js";
import { riseAgentMemory } from "./agent-memory-rise.js";
import { runAgentMemoryStep } from "./agent-memory-step-failures.js";
import { backfillSubjectOrigins } from "./agent-memory-subject-origins.js";
import { readAgentMemoryTurn } from "./agent-memory-turn.js";
import { ghCheckForge, type CheckForge } from "./check-forge.js";
import type { InstructionCaptureContext } from "./instruction-capture-assessment.js";
import { agentMemoryWritable } from "./knowledge-store-writability.js";
import { readPlanLedger } from "./plan-ledger-store.js";

/**
 * ADR-0693 memory upkeep in the knowledge resident, as ADR-0701 amends it. No AI reads an agent's
 * turn: entries come from work records when they change (`agent-memory-from-work`). Each queued
 * turn is read from its own transcript only for what follows the entries that reached it and for
 * the results its reverts undid (ADR-0693 decisions 4 and 5). Those reads make no call, so every
 * queued turn is read in the next cycle and the queue never falls behind.
 */
export type AgentMemoryCycleResult =
  | { status: "unavailable" | "idle" }
  | {
      status: "completed";
      /** Turns read and taken out of the queue. */
      read: number;
      /** Turns whose transcript range no longer verifies, taken out without a read. */
      unreadable: number;
      /**
       * Queued turns with a session whose prompt kept no store sequence, so the cycle's one delivery
       * read started at the store's first delivery for them (pli_0411f564).
       */
      readFromStart: number;
      expired: number;
      /** Entries a check against the owner rules held back or released this cycle. */
      heldAgainstCanon: number;
      releasedByCanon: number;
      /** What that check did: calls it made, entries it settled or could not, and those still due. */
      canonCalls: number;
      checkedAgainstCanon: number;
      failedAgainstCanon: number;
      dueAgainstCanon: number;
      /** Why it asked nothing more; `null` when the check itself did not run through. */
      canonEnded: AgentMemoryCanonEnd | null;
      /** Lessons from checks that failed on pushed commits (ADR-0896), and commits given up unread. */
      failedChecks: number;
      pushedHeadsGivenUp: number;
      /** Pushed commits let go because the repository is on no forge Lervo reads. */
      pushedHeadsWithoutForge: number;
      rose: number;
      /** Lessons the once-per-checkout backfill marked as named from their paths (#1381). */
      subjectOrigins: number;
      /** Why that backfill could not finish this cycle; it runs again next cycle. */
      subjectOriginsFailure: string | null;
    };

/** One resident cycle of agent memory upkeep. */
export async function runAgentMemoryCycle(
  context: InstructionCaptureContext,
  options: {
    openStore?: (root: string) => Promise<KnowledgeStoreStorage>;
    forge?: CheckForge;
  } = {},
): Promise<AgentMemoryCycleResult> {
  const root = context.storage.paths.repositoryRoot;
  const store = await (options.openStore ?? openKnowledgeStoreStorage)(root);
  try {
    if (!agentMemoryWritable(store)) return { status: "unavailable" };
    const now = context.now();
    const { turns, expired } = await listAgentMemoryTurns(root, now);
    const readLedger = () => readPlanLedger(context.storage);
    const result = {
      read: 0,
      unreadable: 0,
      readFromStart: 0,
      expired,
      heldAgainstCanon: 0,
      releasedByCanon: 0,
      canonCalls: 0,
      checkedAgainstCanon: 0,
      failedAgainstCanon: 0,
      dueAgainstCanon: 0,
      canonEnded: null as AgentMemoryCanonEnd | null,
      failedChecks: 0,
      pushedHeadsGivenUp: 0,
      pushedHeadsWithoutForge: 0,
      rose: 0,
      subjectOrigins: 0,
      subjectOriginsFailure: null as string | null,
    };
    // Lessons written before `subjectFrom` existed. One that fails or lost to a write runs again
    // next cycle; until it runs, a lesson by paths alone is refused on those subjects, not joined.
    // A failure is kept as the `origins` step until the backfill finishes (rule_71ba2fb3).
    const origins = await runAgentMemoryStep({
      root,
      step: "origins",
      now,
      run: () =>
        backfillSubjectOrigins({ store, root, now }).catch((error: unknown) => ({
          status: "failed" as const,
          reason: String(error),
        })),
      failed: (value) => (value.status === "failed" ? value.reason : null),
    });
    if (origins?.status === "completed") result.subjectOrigins = origins.changed;
    if (origins?.status === "failed") result.subjectOriginsFailure = origins.reason.slice(0, 400);
    // One read of the deliveries for every queued turn, never one per turn (pli_8eed97c4).
    const reached = readReachedItems(store, turns);
    result.readFromStart = reached.fromStart;
    for (const turn of turns) {
      const read = await readAgentMemoryTurn({ root, turn });
      if (read === null) result.unreadable += 1;
      else {
        const items = reached.byTurn.get(turn.contextEventId) ?? new Set<string>();
        await settleTurnEffects({ store, turn, read, reached: items, now });
        result.read += 1;
      }
      await removeAgentMemoryTurn(root, turn.contextEventId);
    }
    const canon = await checkAgentMemoryAgainstCanon(context, store);
    result.heldAgainstCanon = canon.held;
    result.releasedByCanon = canon.released;
    result.canonCalls = canon.calls;
    result.checkedAgainstCanon = canon.checked;
    result.failedAgainstCanon = canon.failed;
    result.dueAgainstCanon = canon.due;
    result.canonEnded = canon.ended;
    await checkAgentMemoryAnchors({
      root,
      store,
      storage: context.storage,
      readPlanLedger: readLedger,
      now,
    });
    const checks = await runAgentMemoryStep({
      root,
      step: "failed_checks",
      now,
      run: () =>
        keepFailedChecks({
          root,
          store,
          forge: options.forge ?? ghCheckForge(root),
          checkEvidence: createAgentMemoryEvidenceCheck({
            repositoryRoot: root,
            readPlanLedger: readLedger,
          }),
          now,
        }),
      failed: failedChecksUnread,
    });
    result.failedChecks = checks?.kept ?? 0;
    result.pushedHeadsGivenUp = checks?.givenUp ?? 0;
    result.pushedHeadsWithoutForge = checks?.withoutForge ?? 0;
    // ADR-0693 decision 8: team levels and growth, every 6 hours.
    // A failed rise is kept like the anchor steps' failures and runs again when next due.
    const rise = await runAgentMemoryStep({
      root,
      step: "rise",
      now,
      run: () => riseAgentMemory(context, store),
    });
    result.rose = rise?.rose ?? 0;
    const idle =
      turns.length === 0 &&
      expired === 0 &&
      result.failedChecks + result.pushedHeadsGivenUp + result.pushedHeadsWithoutForge === 0 &&
      result.rose === 0 &&
      result.subjectOrigins === 0 &&
      result.subjectOriginsFailure === null &&
      // An entry still due is no work done; a hold or release always counts as checked too.
      result.canonCalls + result.checkedAgainstCanon + result.failedAgainstCanon === 0;
    return idle ? { status: "idle" } : { status: "completed", ...result };
  } finally {
    await store.close();
  }
}

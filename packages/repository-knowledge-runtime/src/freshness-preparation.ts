import { withProcessCostScope } from "@lervo/repository-knowledge";

import { withTurnCalls } from "./convergence-turn-calls.js";
import type { DocumentFreshnessCycleResult } from "./freshness-stage.js";
import { reservedFreshnessTurn } from "./freshness-reserved-turn.js";
import { runReservedFreshnessCycle } from "./freshness-write-route.js";
import { readMaintenanceObservation } from "./maintenance-observation.js";

/**
 * ADR-1025: the provider calls the reserved preparation may make in one resident turn. A finding
 * of four pages takes four calls to ask and, when nothing needs to change, four to review. The
 * bound belongs to the host, because every other repository waits while a turn holds the slot.
 */
export const FRESHNESS_PREPARATION_CALLS_PER_TURN = 8;

/**
 * ADR-1025: the findings one reserved cycle admits. A finding is settled before the turn starts the
 * next one, so the calls settle some instead of starting many.
 */
const FINDINGS_PER_RESERVED_CYCLE = 1;

/** ADR-1184: what the smallest finding takes, one call to ask and one to review or cross-check. */
const CALLS_TO_SETTLE_A_FINDING = 2;

type ReservedCycleContext = Parameters<typeof runReservedFreshnessCycle>[0]["context"];
type CompletedCycle = Extract<DocumentFreshnessCycleResult, { status: "completed" }>;

/**
 * The reserved freshness step, which runs beside convergence work. It applies in the store view
 * what it verified, unless a convergence stage is in flight.
 */
export async function prepareDocumentFreshness(
  /** Its quantum is the call the rest of the turn shares; what preparation spends is taken from it. */
  context: ReservedCycleContext & { providerQuantum: { remaining: number } },
  maximumCalls: number,
  hold: {
    /** Whether the turn ends before its next finding. */
    mustYield: () => Promise<boolean>;
    /** ADR-1205: gives the questions a time of their own, until the returned function is called. */
    beginAsking?: (() => () => void) | undefined;
  },
): Promise<DocumentFreshnessCycleResult> {
  const root = context.storage.paths.repositoryRoot;
  const observed = await readMaintenanceObservation(root, context.storage.manifest.projectId);
  return withTurnCalls(context.providerQuantum, maximumCalls, (calls) => {
    let askingEnds: () => void = () => undefined;
    const turn = reservedFreshnessTurn(() => {
      askingEnds = hold.beginAsking?.() ?? askingEnds;
    });
    const cycle = () =>
      withProcessCostScope("freshness_prepare", () =>
        runReservedFreshnessCycle({
          context: { ...context, providerQuantum: calls },
          maximumCandidates: FINDINGS_PER_RESERVED_CYCLE,
          convergence: observed?.status ?? null,
          turn,
        }),
      );
    const progress = () => turn.taken() - calls.remaining;
    return settleInOneTurn(cycle, progress, async ({ reviewDue }) => {
      const needed = reviewDue ? 1 : turn.othersWait() ? CALLS_TO_SETTLE_A_FINDING : Infinity;
      return calls.remaining >= needed && !(await hold.mustYield());
    }).finally(() => askingEnds());
  });
}

/**
 * ADR-1025: a cycle that proposed "no change needed" leaves its review to the next cycle, which
 * runs in this turn when it may, before a commit moves the sources the answers stand on. ADR-1184:
 * once a finding needs nothing more, the next cycle takes the next one from the same observation.
 * The turn ends when a cycle was put off, made no progress, or may not go on.
 */
async function settleInOneTurn(
  cycle: () => Promise<DocumentFreshnessCycleResult>,
  /** Grows with each document taken and each call made. */
  progress: () => number,
  mayGoOn: (last: CompletedCycle) => Promise<boolean>,
): Promise<DocumentFreshnessCycleResult> {
  let before = progress();
  const first = await cycle();
  if (first.status !== "completed") return first;
  let last: CompletedCycle = first;
  let turn: CompletedCycle = first;
  let moved = progress() > before;
  while (last.deferred === null && moved && (await mayGoOn(last))) {
    before = progress();
    const next = await cycle();
    if (next.status === "unavailable" && next.reason) return { ...turn, deferred: next.reason };
    if (next.status !== "completed") break;
    // A review that refuses the answer by itself makes no call, and its finding is done with too.
    moved = progress() > before || (last.reviewDue && !next.reviewDue);
    last = next;
    turn = joined(turn, next);
  }
  return turn;
}

/** One result for the cycles of a turn: what each did is added up, and the last says how it ended. */
const joined = (turn: CompletedCycle, next: CompletedCycle): CompletedCycle => ({
  ...turn,
  admittedCount: turn.admittedCount + next.admittedCount,
  candidateCount: turn.candidateCount + next.candidateCount,
  verifiedCount: turn.verifiedCount + next.verifiedCount,
  appliedCount: turn.appliedCount + next.appliedCount,
  deferred: next.deferred,
  reviewDue: next.reviewDue,
});

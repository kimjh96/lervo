import { withProcessCostScope, type KnowledgeConvergenceStatus } from "@lervo/repository-knowledge";

import type { RepositoryKnowledgeJobOutcome } from "@lervo/repository-knowledge";
import { runChangeReviewStep } from "./change-review-step.js";
import { runBackLinks, runFullFreshness } from "./document-upkeep.js";
import {
  CYCLE_STEPS,
  type CycleStepName,
  OWNER_TURN_PARTS,
  ownerTurnStep,
  type OwnerTurnStepName,
  STEP,
} from "./cycle-step-order.js";
import { prepareDocumentFreshness } from "./freshness-preparation.js";
import type { DocumentFreshnessCycleResult } from "./freshness-stage.js";
import type { ownerTurnWork, OwnerTurnCaptureWorkResult } from "./owner-turn-capture-work.js";
import { runPracticeLearningCycle } from "./practice-stage.js";
import type { TurnStep, TurnStepEnd } from "./turn-steps.js";
import type { KeptFindings, KnowledgeWorkerCycleInput } from "./worker-cycle-contract.js";

/** What the steps of one turn found so far. */
export interface CycleFindings {
  outcomes: RepositoryKnowledgeJobOutcome[];
  convergence: KnowledgeConvergenceStatus | null;
  freshness: DocumentFreshnessCycleResult | null;
}

/** Why a turn ended at a step, before the steps left. */
export type CycleEnding =
  | { why: "prepared"; freshness: DocumentFreshnessCycleResult }
  | { why: "recovery_required" }
  | { why: "materialization_busy" };

type StepWork = Omit<TurnStep<CycleEnding>, "name">;

const ended = (ran = true): TurnStepEnd<CycleEnding> => ({ status: "ended", ran });

/** Whether the freshness stage looked at the documents, or found that none had changed. */
const lookedAtDocuments = (result: DocumentFreshnessCycleResult): boolean =>
  result.status === "completed" || result.status === "unchanged";

/** Whether preparation did the cycle's work: it spent the provider quantum or moved a candidate. */
const preparationEndsTurn = (
  prepared: DocumentFreshnessCycleResult,
  remainingCalls: number,
): boolean =>
  prepared.status === "completed" &&
  (remainingCalls <= 0 ||
    prepared.candidateCount > 0 ||
    prepared.verifiedCount > 0 ||
    prepared.deferred !== null);

/** The steps of `CYCLE_STEPS`, each with its work; what they find goes to `findings` and `kept`. */
export function cycleSteps(input: {
  cycle: KnowledgeWorkerCycleInput;
  findings: CycleFindings;
  kept: KeptFindings;
  /** The provider calls the steps of this turn share; each part of owner-turn work has its own. */
  providerQuantum: { remaining: number };
  practiceContext: Parameters<typeof runPracticeLearningCycle>[0];
  reviewContext: Parameters<typeof runChangeReviewStep>[1];
  freshnessContext: Parameters<typeof prepareDocumentFreshness>[0];
  ownerTurns: ReturnType<typeof ownerTurnWork>;
  mustYield: () => Promise<boolean>;
  observeTerminalSkills: () => Promise<boolean>;
  retainArtifacts: () => Promise<void>;
  retainState: () => Promise<void>;
  /** Runs convergence and records what it found, or says why it stopped before it could. */
  converge: () => Promise<KnowledgeConvergenceStatus | "recovery_required" | "busy">;
  /** Where convergence was last seen to stand, for a document step that runs before it. */
  lastConvergence: () => Promise<KnowledgeConvergenceStatus>;
}): TurnStep<CycleEnding>[] {
  const { findings, kept, providerQuantum, freshnessContext } = input;
  const standing = async () => findings.convergence ?? (await input.lastConvergence());
  const ownerTurnParts = Object.fromEntries(
    OWNER_TURN_PARTS.map((part): [OwnerTurnStepName, StepWork] => [
      ownerTurnStep(part),
      {
        locked: true,
        run: async () =>
          ended(await withProcessCostScope("owner_turns", input.ownerTurns.parts[part])),
      },
    ]),
  ) as Record<OwnerTurnStepName, StepWork>;
  const work: Record<CycleStepName, StepWork> = {
    ...ownerTurnParts,
    [STEP.terminalSkills]: {
      locked: false,
      run: async () =>
        (await input.observeTerminalSkills()) ? ended() : { status: "gave_way" as const },
    },
    // ADR-0660: under this host's retention turn, so the host-wide pace holds in full cycles too.
    [STEP.artifactRetention]: {
      locked: false,
      run: async () => {
        await input.retainArtifacts();
        return ended();
      },
    },
    [STEP.freshnessPreparation]: {
      locked: true,
      // Without a call it could only observe, so it keeps its place instead.
      ready: () => providerQuantum.remaining > 0,
      run: async () => {
        const freshness = await prepareDocumentFreshness(
          freshnessContext,
          input.cycle.maximumFreshnessPreparationCallsPerTurn ??
            input.cycle.maximumProviderCallsPerTurn ??
            Number.MAX_SAFE_INTEGER,
          input.mustYield,
        );
        kept.freshnessPreparation = freshness;
        const ran = lookedAtDocuments(freshness);
        return preparationEndsTurn(freshness, providerQuantum.remaining)
          ? { status: "ends_turn", ran, ending: { why: "prepared", freshness } }
          : ended(ran);
      },
    },
    [STEP.retention]: {
      locked: true,
      run: async () => {
        await withProcessCostScope("retention", input.retainState);
        return ended();
      },
    },
    [STEP.practice]: {
      locked: true,
      run: async () => {
        await withProcessCostScope("practice", () =>
          runPracticeLearningCycle(input.practiceContext, "write"),
        );
        return ended();
      },
    },
    [STEP.changeReview]: {
      locked: true,
      run: async () => {
        const outcomes = await runChangeReviewStep(input.cycle, input.reviewContext);
        kept.outcomes = findings.outcomes = outcomes ?? [];
        return ended(outcomes !== null);
      },
    },
    [STEP.convergence]: {
      locked: true,
      run: async () => {
        const convergence = await input.converge();
        if (convergence === "recovery_required" || convergence === "busy")
          return {
            status: "ends_turn",
            ran: false,
            ending: {
              why: convergence === "busy" ? "materialization_busy" : "recovery_required",
            },
          };
        kept.convergence = findings.convergence = convergence;
        return ended();
      },
    },
    [STEP.backLinks]: {
      locked: true,
      run: async () => {
        kept.backLinks = await runBackLinks(freshnessContext, await standing());
        return ended(kept.backLinks.status === "completed");
      },
    },
    [STEP.freshness]: {
      locked: true,
      run: async () => {
        findings.freshness = await runFullFreshness(freshnessContext, await standing());
        return ended(lookedAtDocuments(findings.freshness));
      },
    },
  };
  return CYCLE_STEPS.map(({ name }) => ({ name, ...work[name] }));
}

/** The owner-turn result a turn carries: whole, or only what it could not keep of the parts it ran. */
export function ownerTurnFindings(
  ownerTurns: ReturnType<typeof ownerTurnWork>,
): { ownerTurns: OwnerTurnCaptureWorkResult } | Record<string, never> {
  const result = ownerTurns.result();
  return result === null ? {} : { ownerTurns: result };
}

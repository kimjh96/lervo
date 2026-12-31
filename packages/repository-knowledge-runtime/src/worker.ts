import { readRepositoryHold } from "@lervo/repository-registry";
import { fullCycleRetentionSlice } from "./full-cycle-retention-slice.js";
import { CYCLE_STEPS } from "./cycle-step-order.js";
import {
  cycleSteps,
  ownerTurnFindings,
  type CycleEnding,
  type CycleFindings,
} from "./cycle-steps.js";
import { runPracticeLearningCycle } from "./practice-stage.js";
import { loadConvergenceDelegation } from "./delegation.js";
import { foregroundWorkPending } from "./foreground-admission.js";
import type { ProjectStorage } from "@lervo/project-storage";
import type { ConvergenceOwnerVerdict } from "./convergence-owner-verdict.js";
import {
  requeueStalledRepositoryKnowledgeJobs,
  withProcessCostScope,
  withRepositoryKnowledgeScanReuse,
  type KnowledgeConvergenceStatus,
} from "@lervo/repository-knowledge";
import { withRepositoryKnowledgeWorkerLock } from "@lervo/repository-knowledge-compiler";
import { convergenceRuntimeContext } from "./convergence-runtime-context.js";
import { convergenceRecoveryStatus } from "./recovery-status.js";
import { runNonOwnerCycle } from "./non-owner-cycle.js";
import { ownerTurnWork, runOwnerTurnCaptureWork } from "./owner-turn-capture-work.js";
import { materializationTransactionState } from "./materialization-transaction.js";
import { inspectConvergenceDebt } from "./status.js";
import { isUpgradePreemption, upgradePreemptionOf } from "./upgrade-preemption.js";
import {
  readMaintenanceObservation,
  recordMaintenanceObservation,
} from "./maintenance-observation.js";
import { beginMaintenanceTurn } from "./maintenance-schedule.js";
import type {
  KeptFindings,
  KnowledgeCycleYieldReason,
  KnowledgeWorkerCycleInput,
  KnowledgeWorkerCycleOutcome,
} from "./worker-cycle-contract.js";

/** Whom the cycle gave way to; a caller that names nobody only ever gives way to an upgrade. */
const yieldReasonOf = (input: KnowledgeWorkerCycleInput): KnowledgeCycleYieldReason =>
  input.yieldReason?.() ?? "knowledge_cycle_yielded_to_upgrade";
const yielded = (input: KnowledgeWorkerCycleInput) =>
  ({ status: "busy", reason: yieldReasonOf(input) }) as const;
import { compactConvergenceWorkforce } from "./workforce-retention.js";
import { compactConvergenceWorkspaces } from "./workspace-retention.js";
import { withStopCauseStatus } from "./stage-failure-cause.js";
import { workerCycleBoundaries } from "./worker-cycle-boundaries.js";
import { withNormalizationBacklog } from "./normalization-backlog.js";
import { runConvergenceTurn } from "./convergence-turn.js";
import { observeTerminalSkillsUnlessUpgradeWaits } from "./terminal-skill-observation.js";
import { runTurnSteps, type TurnEnd } from "./turn-steps.js";

/**
 * Startup, idle timer, event wakeups and detached CLI calls compose this same owner.
 *
 * ADR-0706: a cycle's discovery, currency, layout, lint and freshness inspections each scan the
 * repository. One cycle shares one scan among them while its fingerprint holds (ADR-0582), and
 * releases it when the cycle ends.
 *
 * ADR-0832: a stage that a waiting upgrade abandoned, such as a repository observation, ends the
 * cycle as a yield to the upgrade, like the checks between stages (ADR-0574), wherever it was.
 */
export async function runAutonomousKnowledgeWorker(
  input: KnowledgeWorkerCycleInput,
): Promise<KnowledgeWorkerCycleOutcome> {
  // Held outside the cycle, so a stage an upgrade abandons does not take the result with it, and
  // added here alone, so no way a cycle ends can leave it out.
  const kept: KeptFindings = {};
  try {
    const outcome = await withRepositoryKnowledgeScanReuse(() =>
      runKnowledgeWorkerCycle(input, kept),
    );
    if (outcome.status === "busy") return { ...outcome, ...kept };
    // A whole result of the owner-turn work carries these within it.
    const { ownerTurnsUnkept, ...findings } = kept;
    const carried = !("ownerTurns" in outcome) && ownerTurnsUnkept !== undefined;
    return { ...outcome, ...findings, ...(carried ? { ownerTurnsUnkept } : {}) };
  } catch (error) {
    if (isUpgradePreemption(error)) return { ...yielded(input), ...kept };
    throw error;
  }
}

/** Why a convergence pass stopped before its stages settled; any other failure propagates. */
async function convergenceStopReason(
  error: unknown,
  root: string,
): Promise<"recovery_required" | "busy"> {
  // Another process's transaction can begin while discovery reads knowledge currency.
  if ((error as { code?: unknown } | null)?.code !== "knowledge_recovery_required") throw error;
  return (await materializationTransactionState(root)) === "recovery_required"
    ? "recovery_required"
    : "busy";
}

/** The most stages one convergence turn runs when neither the caller nor the delegation says less. */
const MAXIMUM_STAGES_PER_TURN = 8;

function stagesPerTurn(
  requested: number | undefined,
  delegation: Awaited<ReturnType<typeof loadConvergenceDelegation>>,
): number {
  return Math.min(
    requested ?? MAXIMUM_STAGES_PER_TURN,
    delegation?.delegation.resourceCeilings.maximumStages ?? MAXIMUM_STAGES_PER_TURN,
  );
}

/** Bounds what earlier convergence work left and gives stalled change jobs their turn again. */
async function retainConvergenceState(storage: ProjectStorage): Promise<void> {
  await compactConvergenceWorkspaces(storage);
  await compactConvergenceWorkforce(storage);
  await requeueStalledRepositoryKnowledgeJobs({
    repositoryRoot: storage.paths.repositoryRoot,
    events: storage.events,
  });
}

/**
 * Records what the cycle found of convergence, as soon as it is known: a cycle that gives way or
 * fails in a later step has still looked at the repository. ADR-0562 section 3: the recorded stop
 * names its cause, such as the failed verification command.
 */
async function recordConvergence(
  storage: ProjectStorage,
  owner: ConvergenceOwnerVerdict | null,
  convergence: KnowledgeConvergenceStatus,
): Promise<KnowledgeConvergenceStatus> {
  await recordMaintenanceObservation({
    root: storage.paths.repositoryRoot,
    projectId: storage.manifest.projectId,
    status: await withNormalizationBacklog(
      storage,
      await withStopCauseStatus(storage, convergence),
    ),
    owner,
    source: "worker",
  });
  return convergence;
}

interface KnownConvergence {
  convergence: KnowledgeConvergenceStatus;
  convergenceObservedAt?: string;
}

/**
 * What a turn that did not look at convergence says of it: the last observation and when that was
 * made, or null without one. It records nothing, because a new time would show an old reason as
 * today's.
 */
async function observedConvergence(storage: ProjectStorage): Promise<KnownConvergence | null> {
  const observed = await readMaintenanceObservation(
    storage.paths.repositoryRoot,
    storage.manifest.projectId,
  );
  return observed === null
    ? null
    : { convergence: observed.status, convergenceObservedAt: observed.observedAt };
}

/** The same for a turn that has the time to look when there is no observation; it records that. */
async function lastKnownConvergence(
  storage: ProjectStorage,
  record: (status: KnowledgeConvergenceStatus) => Promise<KnowledgeConvergenceStatus>,
): Promise<KnownConvergence> {
  return (
    (await observedConvergence(storage)) ?? {
      convergence: await record((await inspectConvergenceDebt(storage)).status),
    }
  );
}

/** What every provider call of a cycle needs, whichever step makes it. */
function providerCallContext(
  input: KnowledgeWorkerCycleInput,
  signal: AbortSignal,
  liveWorkPending: () => Promise<boolean>,
) {
  return {
    storage: input.storage,
    provider: input.provider,
    ...(input.executable === undefined ? {} : { executable: input.executable }),
    ...(input.admissionDirectory === undefined
      ? {}
      : { admissionDirectory: input.admissionDirectory }),
    signal,
    liveWorkPending,
  };
}

/** Everything one cycle's steps are given: its calls, its stops, and the contexts made of them. */
function cycleContexts(input: KnowledgeWorkerCycleInput) {
  const signal = input.signal ?? new AbortController().signal;
  const liveWorkPending =
    input.liveWorkPending ?? foregroundWorkPending(input.storage.paths.repositoryRoot);
  const callsPerTurn = input.maximumProviderCallsPerTurn ?? Number.MAX_SAFE_INTEGER;
  const providerQuantum = { remaining: callsPerTurn };
  const callContext = providerCallContext(input, signal, liveWorkPending);
  const upgradePreemption = upgradePreemptionOf(input);
  const shared = {
    ...upgradePreemption,
    ...callContext,
    ...(input.sourceObservation === undefined
      ? {}
      : { sourceObservation: input.sourceObservation }),
  };
  const contextFor = (storage: ProjectStorage, calls: { remaining: number }) =>
    convergenceRuntimeContext({ ...shared, providerQuantum: calls }, storage);
  return {
    signal,
    liveWorkPending,
    callsPerTurn,
    providerQuantum,
    callContext,
    contextFor,
    upgradePreemption,
    boundaries: workerCycleBoundaries(input),
    practiceContext: { ...callContext, providerQuantum, now: () => new Date() },
  };
}

async function runKnowledgeWorkerCycle(
  input: KnowledgeWorkerCycleInput,
  kept: KeptFindings,
): Promise<KnowledgeWorkerCycleOutcome> {
  // ADR-0561: the owner's repository hold stops every effect of the resident here. Nothing is
  // lost: queued owner turns and pending stages stay due until the owner releases the hold.
  if ((await readRepositoryHold(input.storage.paths.repositoryRoot)) !== null)
    return { status: "busy", reason: "repository_owner_hold" };
  const owner = input.owner === undefined ? null : await input.owner();
  const contexts = cycleContexts(input);
  // Each part of the owner-turn work bounds its own calls, and none spends a call of the steps after
  // it (ADR-1140).
  const ownerTurnInput = {
    ...contexts.callContext,
    onUnkept: (step: string, why: string) =>
      void Object.assign((kept.ownerTurnsUnkept ??= {}), { [step]: why }),
  };
  const retainArtifacts = () =>
    fullCycleRetentionSlice(
      input,
      contexts.liveWorkPending,
      contexts.signal,
      contexts.boundaries.at,
    );
  if (owner !== null && owner.role !== "owner") {
    const { mustYield } = contexts.boundaries;
    if (!(await observeTerminalSkillsUnlessUpgradeWaits(input, kept))) return yielded(input);
    await retainArtifacts();
    return runNonOwnerCycle({
      storage: input.storage,
      owner,
      captureOwnerTurns: () =>
        withProcessCostScope("owner_turns", () =>
          runOwnerTurnCaptureWork({ ...ownerTurnInput, mustYield }),
        ),
      observePractice: () => runPracticeLearningCycle(contexts.practiceContext, "observe"),
      mustYield,
      yieldReason: () => yieldReasonOf(input),
    });
  }
  return runConvergenceOwnerCycle({
    input,
    kept,
    owner,
    contexts,
    retainArtifacts,
    ownerTurns: ownerTurnWork({
      ...ownerTurnInput,
      applyOwnerStatedInstructions: input.applyOwnerStatedInstructions,
    }),
  });
}

/** How a turn that could not take the worker lock or its repository ends. */
type KeptOut = Extract<KnowledgeWorkerCycleOutcome, { status: "busy" }>;

/**
 * The turn of the host that owns convergence. Its steps begin in the order the schedule gives, so
 * the ones that earlier turns did not reach come first (`maintenance-schedule.ts`).
 */
async function runConvergenceOwnerCycle(given: {
  input: KnowledgeWorkerCycleInput;
  kept: KeptFindings;
  owner: ConvergenceOwnerVerdict | null;
  contexts: ReturnType<typeof cycleContexts>;
  retainArtifacts: () => Promise<void>;
  ownerTurns: ReturnType<typeof ownerTurnWork>;
}): Promise<KnowledgeWorkerCycleOutcome> {
  const { input, kept, owner, contexts, ownerTurns } = given;
  const { boundaries, callContext, callsPerTurn, contextFor, providerQuantum } = contexts;
  const root = input.storage.paths.repositoryRoot;
  const context = contextFor(input.storage, providerQuantum);
  const record = (convergence: KnowledgeConvergenceStatus) =>
    recordConvergence(input.storage, owner, convergence);
  const findings: CycleFindings = { outcomes: [], convergence: null, freshness: null };
  const converge = async () => {
    const delegation = await loadConvergenceDelegation(root);
    try {
      return await record(
        await withProcessCostScope("convergence", () =>
          runConvergenceTurn({
            cycle: input,
            callContext,
            contextFor,
            shared: providerQuantum,
            maximumCalls: input.maximumConvergenceCallsPerTurn ?? callsPerTurn,
            maximumStages: stagesPerTurn(input.maximumStages, delegation),
            boundaries,
          }),
        ),
      );
    } catch (error) {
      // An upgrade abandoned the opening scan, so this turn looked at nothing.
      if (isUpgradePreemption(error)) Object.assign(kept, await observedConvergence(input.storage));
      return convergenceStopReason(error, root);
    }
  };
  const steps = cycleSteps({
    cycle: input,
    findings,
    kept,
    providerQuantum,
    practiceContext: contexts.practiceContext,
    reviewContext: context,
    freshnessContext: {
      ...contexts.upgradePreemption,
      ...callContext,
      signal: context.signal,
      liveWorkPending: context.liveWorkPending,
      now: () => new Date(),
      providerQuantum,
    },
    ownerTurns,
    mustYield: boundaries.mustYield,
    observeTerminalSkills: () => observeTerminalSkillsUnlessUpgradeWaits(input, kept),
    retainArtifacts: given.retainArtifacts,
    retainState: () => retainConvergenceState(input.storage),
    converge,
    lastConvergence: async () => (await lastKnownConvergence(input.storage, record)).convergence,
  });
  let keptOut: KeptOut | null = null;
  const end = await runTurnSteps<CycleEnding>({
    turn: await beginMaintenanceTurn(root, CYCLE_STEPS, () => new Date()),
    steps,
    // A spent share does not stop a turn's first step: a turn that begins none ends no wait.
    mayNotBegin: (begunOne) => (begunOne ? boundaries.mustYield() : boundaries.mustEndRound()),
    underLock: async (work) => {
      const held = await withRepositoryKnowledgeWorkerLock(
        root,
        "knowledge_cycle",
        async (): Promise<TurnEnd<CycleEnding>> => {
          const transaction = await materializationTransactionState(root);
          if (transaction === "busy")
            return { status: "ended_by_step", ending: { why: "materialization_busy" } };
          if (transaction === "recovery_required")
            return { status: "ended_by_step", ending: { why: "recovery_required" } };
          return work();
        },
      );
      if (held.status === "processed") return held.result;
      keptOut = { status: "busy", reason: "knowledge_worker_lock_held", heldBy: held.heldBy };
      return { status: "gave_way" };
    },
  });
  if (keptOut !== null) return keptOut;
  if (end.status === "gave_way") return yielded(input);
  const found = { outcomes: findings.outcomes, ...ownerTurnFindings(ownerTurns) };
  if (end.status === "ended_by_step") {
    const { ending } = end;
    if (ending.why === "materialization_busy")
      return { status: "busy", reason: "knowledge_materialization_busy" };
    if (ending.why === "recovery_required")
      return {
        status: "processed",
        ...found,
        convergence: await record(convergenceRecoveryStatus(input.storage)),
      };
    return {
      status: "processed",
      ...found,
      ...(findings.convergence === null
        ? await lastKnownConvergence(input.storage, record)
        : { convergence: findings.convergence }),
      onlyPrepared: true,
      freshness: ending.freshness,
    };
  }
  return {
    status: "processed",
    ...found,
    convergence:
      findings.convergence ?? (await lastKnownConvergence(input.storage, record)).convergence,
    ...(findings.freshness === null ? {} : { freshness: findings.freshness }),
  };
}

import { readRepositoryHold } from "@lervo/repository-registry";
import { fullCycleRetentionSlice } from "./full-cycle-retention-slice.js";
import { runCycleIntake } from "./cycle-intake.js";
import { runDocumentUpkeep } from "./document-upkeep.js";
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
import type { DocumentFreshnessCycleResult } from "./freshness-stage.js";
import { prepareDocumentFreshness } from "./freshness-preparation.js";
import { runNonOwnerCycle } from "./non-owner-cycle.js";
import { runOwnerTurnCaptureWork } from "./owner-turn-capture-work.js";
import { materializationTransactionState } from "./materialization-transaction.js";
import { inspectConvergenceDebt } from "./status.js";
import { isUpgradePreemption, upgradePreemptionOf } from "./upgrade-preemption.js";
import {
  readMaintenanceObservation,
  recordMaintenanceObservation,
} from "./maintenance-observation.js";
import { convergenceNoLongerOverdue, turnBeginsWithConvergence } from "./maintenance-schedule.js";
import type {
  KeptFindings,
  KnowledgeCycleYieldReason,
  KnowledgeWorkerCycleInput,
  KnowledgeWorkerCycleOutcome,
} from "./worker-cycle-contract.js";

/** A live materialization owns the repository; the cycle yields like a held worker lock. */
const MATERIALIZATION_BUSY = Symbol("materialization_busy");
/** ADR-0574, ADR-0982: the cycle gave way between two steps, to an upgrade or another repository. */
const YIELDED = Symbol("yielded");

/** Whom the cycle gave way to; a caller that names nobody only ever gives way to an upgrade. */
const yieldReasonOf = (input: KnowledgeWorkerCycleInput): KnowledgeCycleYieldReason =>
  input.yieldReason?.() ?? "knowledge_cycle_yielded_to_upgrade";
const yielded = (input: KnowledgeWorkerCycleInput) =>
  ({ status: "busy", reason: yieldReasonOf(input) }) as const;
import { compactConvergenceWorkforce } from "./workforce-retention.js";
import { compactConvergenceWorkspaces } from "./workspace-retention.js";
import { withStopCauseStatus } from "./stage-failure-cause.js";
import { workerCycleBoundaries } from "./worker-cycle-boundaries.js";
import { runConvergenceTurn } from "./convergence-turn.js";
import type { OwnerRuleApply } from "./owner-turn-step-failures.js";
import { observeTerminalSkillsUnlessUpgradeWaits } from "./terminal-skill-observation.js";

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
    // An outcome that is not busy carries the result of the owner-turn work, and these within it.
    const { ownerTurnsUnkept: _carried, ...findings } = kept;
    return { ...outcome, ...findings };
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

/** Whether preparation did the cycle's work: it spent the provider quantum or moved a candidate. */
function preparationEndsCycle(
  prepared: DocumentFreshnessCycleResult | null,
  remainingCalls: number,
): prepared is Extract<DocumentFreshnessCycleResult, { status: "completed" }> {
  return (
    prepared?.status === "completed" &&
    (remainingCalls <= 0 ||
      prepared.candidateCount > 0 ||
      prepared.verifiedCount > 0 ||
      prepared.deferred !== null)
  );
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
    status: await withStopCauseStatus(storage, convergence),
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

async function runKnowledgeWorkerCycle(
  input: KnowledgeWorkerCycleInput,
  kept: KeptFindings,
): Promise<KnowledgeWorkerCycleOutcome> {
  const root = input.storage.paths.repositoryRoot;
  // ADR-0561: the owner's repository hold stops every effect of the resident here. Nothing is
  // lost: queued owner turns and pending stages stay due until the owner releases the hold.
  if ((await readRepositoryHold(root)) !== null)
    return { status: "busy", reason: "repository_owner_hold" };
  const owner = input.owner === undefined ? null : await input.owner();
  // ADR-1053: the turn after one that never reached convergence begins with it. A host that
  // converges nothing has only the one order, so it neither reads nor writes the schedule.
  const convergenceFirst =
    (owner === null || owner.role === "owner") && (await turnBeginsWithConvergence(root));
  const observeTerminalSkills = () => observeTerminalSkillsUnlessUpgradeWaits(input, kept);
  if (!convergenceFirst && !(await observeTerminalSkills())) return yielded(input);
  const signal = input.signal ?? new AbortController().signal;
  const liveWorkPending = input.liveWorkPending ?? foregroundWorkPending(root);
  const boundaries = workerCycleBoundaries(input);
  const { mustYield } = boundaries;
  const callsPerTurn = input.maximumProviderCallsPerTurn ?? Number.MAX_SAFE_INTEGER;
  // ADR-0881: owner-turn work runs before convergence in every turn and nearly always has a call to
  // make, so it holds a quantum of its own and cannot spend the one convergence needs.
  const ownerTurnQuantum = { remaining: callsPerTurn };
  const providerQuantum = { remaining: callsPerTurn };
  const callContext = providerCallContext(input, signal, liveWorkPending);
  const practiceContext = { ...callContext, providerQuantum, now: () => new Date() };
  const upgradePreemption = upgradePreemptionOf(input);
  const ownerTurnWork = (applyOwnerStatedInstructions?: OwnerRuleApply) =>
    withProcessCostScope("owner_turns", () =>
      runOwnerTurnCaptureWork({
        ...callContext,
        applyOwnerStatedInstructions,
        mustYield,
        onUnkept: (step, why) => void ((kept.ownerTurnsUnkept ??= {})[step] = why),
        providerQuantum: ownerTurnQuantum,
      }),
    );
  // ADR-0660: under this host's retention turn, so the host-wide pace holds in full cycles too.
  await fullCycleRetentionSlice(input, liveWorkPending, signal, boundaries.at);
  if (owner !== null && owner.role !== "owner") {
    return runNonOwnerCycle({
      storage: input.storage,
      owner,
      captureOwnerTurns: ownerTurnWork,
      observePractice: () => runPracticeLearningCycle(practiceContext, "observe"),
      mustYield,
      yieldReason: () => yieldReasonOf(input),
    });
  }
  const shared = {
    ...upgradePreemption,
    ...callContext,
    ...(input.sourceObservation === undefined
      ? {}
      : { sourceObservation: input.sourceObservation }),
  };
  const contextFor = (storage: ProjectStorage, calls: { remaining: number }) =>
    convergenceRuntimeContext({ ...shared, providerQuantum: calls }, storage);
  const context = contextFor(input.storage, providerQuantum);
  const freshnessContext = {
    ...upgradePreemption,
    ...callContext,
    signal: context.signal,
    liveWorkPending: context.liveWorkPending,
    now: () => new Date(),
    providerQuantum: context.providerQuantum!,
  };
  const intake = () =>
    runCycleIntake({
      cycle: input,
      ownerTurnWork,
      practiceContext,
      reviewContext: context,
      mustYield,
      kept,
    });
  const record = (convergence: KnowledgeConvergenceStatus) =>
    recordConvergence(input.storage, owner, convergence);
  const result = await withRepositoryKnowledgeWorkerLock(root, "knowledge_cycle", async () => {
    const transaction = await materializationTransactionState(root);
    if (transaction === "busy") return MATERIALIZATION_BUSY;
    if (transaction === "recovery_required")
      return { outcomes: [], convergence: await record(convergenceRecoveryStatus(input.storage)) };
    if (await mustYield()) return YIELDED;
    if (!convergenceFirst) {
      const freshnessCalls = input.maximumFreshnessPreparationCallsPerTurn ?? callsPerTurn;
      const prepared = await prepareDocumentFreshness(freshnessContext, freshnessCalls, mustYield);
      if (prepared !== null) kept.freshnessPreparation = prepared;
      if (preparationEndsCycle(prepared, providerQuantum.remaining)) {
        await convergenceNoLongerOverdue(root);
        return {
          outcomes: [],
          ...(await lastKnownConvergence(input.storage, record)),
          onlyPrepared: true as const,
          freshness: prepared,
        };
      }
      if (await mustYield()) return YIELDED;
    }
    await withProcessCostScope("retention", () => retainConvergenceState(input.storage));
    const before = convergenceFirst ? null : await intake();
    if (!convergenceFirst && before === null) return YIELDED;
    if (await mustYield()) return YIELDED;
    await convergenceNoLongerOverdue(root);
    const delegation = await loadConvergenceDelegation(root);
    let convergence: KnowledgeConvergenceStatus;
    try {
      convergence = await withProcessCostScope("convergence", () =>
        runConvergenceTurn({
          cycle: input,
          callContext,
          contextFor,
          shared: providerQuantum,
          maximumCalls: input.maximumConvergenceCallsPerTurn ?? callsPerTurn,
          maximumStages: stagesPerTurn(input.maximumStages, delegation),
          boundaries,
        }),
      );
    } catch (error) {
      // An upgrade abandoned the opening scan, so this turn looked at nothing.
      if (isUpgradePreemption(error)) Object.assign(kept, await observedConvergence(input.storage));
      const stopped = await convergenceStopReason(error, root);
      if (stopped === "busy") return MATERIALIZATION_BUSY;
      const recovery = await record(convergenceRecoveryStatus(input.storage));
      return { outcomes: [], convergence: recovery, ...before };
    }
    kept.convergence = await record(convergence);
    const taken = before ?? (await intake());
    if (taken === null) return YIELDED;
    const freshness = await runDocumentUpkeep(freshnessContext, convergence, mustYield, kept);
    if (freshness === null) return YIELDED;
    return { ...taken, convergence, freshness };
  });
  if (result.status === "busy") {
    // The worker that holds the repository takes this turn, so a mark this one set goes with it.
    if (!convergenceFirst) await convergenceNoLongerOverdue(root);
    return { status: "busy", reason: "knowledge_worker_lock_held", heldBy: result.heldBy };
  }
  if (result.result === MATERIALIZATION_BUSY)
    return { status: "busy", reason: "knowledge_materialization_busy" };
  if (result.result === YIELDED) return yielded(input);
  if (convergenceFirst && ((await mustYield()) || !(await observeTerminalSkills())))
    return yielded(input);
  return { status: "processed", ...result.result };
}

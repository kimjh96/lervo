import { readRepositoryHold } from "@lervo/repository-registry";
import { fullCycleRetentionSlice } from "./full-cycle-retention-slice.js";
import { checkoutBaseHold } from "./checkout-base-branch.js";
import { keepConvergenceDelegationHostLocal } from "./delegation-tracking.js";
import {
  runDecisionComparisonStep,
  type DecisionComparisonLane,
  type DecisionComparisonStepResult,
} from "./decision-comparison-step.js";
import { runPracticeLearningCycle } from "./practice-stage.js";
import { loadConvergenceDelegation } from "./delegation.js";
import { foregroundWorkPending } from "./foreground-admission.js";
import type { ProjectStorage } from "@lervo/project-storage";
import {
  processRepositoryKnowledgeJobs,
  requeueStalledRepositoryKnowledgeJobs,
  withProcessCostScope,
  withRepositoryKnowledgeScanReuse,
  type KnowledgeConvergenceStatus,
} from "@lervo/repository-knowledge";
import { withRepositoryKnowledgeWorkerLock } from "@lervo/repository-knowledge-compiler";
import { changeReviewDeferred } from "./change-review-admission.js";
import { createChangeReviewHost } from "./change-review-host.js";
import { createConvergenceRuntimeHost } from "./host.js";
import { convergenceRuntimeContext } from "./convergence-runtime-context.js";
import { convergenceRecoveryStatus } from "./recovery-status.js";
import type { DocumentFreshnessCycleResult } from "./freshness-stage.js";
import {
  runDocumentFreshnessCycleByWriteRoute,
  runReservedFreshnessCycle,
} from "./freshness-write-route.js";
import { documentFreshnessMayRun } from "./freshness-convergence-gate.js";
import { runBackLinkStep, type BackLinkStepResult } from "./back-link-step.js";
import { runNonOwnerCycle } from "./non-owner-cycle.js";
import { runOwnerTurnCaptureWork } from "./owner-turn-capture-work.js";
import { materializationTransactionState } from "./materialization-transaction.js";
import { inspectConvergenceDebt } from "./status.js";
import { processConvergenceByWriteRoute } from "./convergence-write-route.js";
import { isUpgradePreemption, withUpgradeSignal } from "./upgrade-preemption.js";
import {
  readMaintenanceObservation,
  recordMaintenanceObservation,
} from "./maintenance-observation.js";
import { reserveFreshnessPreparation } from "./maintenance-schedule.js";
import type {
  KnowledgeWorkerCycleInput,
  KnowledgeWorkerCycleOutcome,
} from "./worker-cycle-contract.js";

/** A live materialization owns the repository; the cycle yields like a held worker lock. */
const MATERIALIZATION_BUSY = Symbol("materialization_busy");
/** ADR-0574: an upgrade waits for the host's full-cycle admission; the cycle stopped between stages. */
const YIELDED_TO_UPGRADE = Symbol("yielded_to_upgrade");
const yieldedToUpgrade = {
  status: "busy",
  reason: "knowledge_cycle_yielded_to_upgrade",
} as const;
import { compactConvergenceWorkforce } from "./workforce-retention.js";
import { compactConvergenceWorkspaces } from "./workspace-retention.js";
import { withStopCauseStatus } from "./stage-failure-cause.js";
import { workerCycleBoundaries } from "./worker-cycle-boundaries.js";
import { convergenceStageTurn } from "./convergence-stage-turn.js";
import { convergenceStageAdmitted } from "./stage-admission-wait.js";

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
  // Held outside the cycle, so a stage an upgrade abandons does not take the result with it.
  const kept: KeptPreparation = {};
  try {
    return await withRepositoryKnowledgeScanReuse(() => runKnowledgeWorkerCycle(input, kept));
  } catch (error) {
    if (isUpgradePreemption(error)) return { ...yieldedToUpgrade, ...kept };
    throw error;
  }
}

/**
 * ADR-0545: the owner stated these rules, so no review command waits on the owner or an agent. A
 * failure leaves every candidate stored for the next cycle and blocks nothing. The owner-turn work
 * applies them between capture and scope derivation, so a captured rule is due for derivation
 * in the cycle that stores it (ADR-0732), and an upgrade waiting by then stops them first
 * (ADR-0574).
 */
function ownerRuleApply(
  apply: (() => Promise<unknown>) | undefined,
  upgradeWaiting: () => Promise<boolean>,
): (() => Promise<void>) | undefined {
  if (apply === undefined) return undefined;
  return async () => {
    if (await upgradeWaiting()) return;
    await withProcessCostScope("owner_rules", async () => apply());
  };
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

/**
 * Transcript evidence is host-local observation; it requires no provider call or convergence
 * authority. ADR-0832: a waiting upgrade stops it between turns and the rest stay queued; the
 * answer is whether it ran to its end.
 */
function observeTerminalSkillsUnlessUpgradeWaits(input: KnowledgeWorkerCycleInput) {
  return withProcessCostScope("terminal_skills", () =>
    withUpgradeSignal(input, async (upgrade) => {
      await withRepositoryKnowledgeWorkerLock(input.storage.paths.repositoryRoot, async () => {
        // Keep resident parsing lazy: hooks import the package's observation-only queue exports.
        const { runTerminalSkillObservationCycle } = await import("./terminal-skill-stage.js");
        return runTerminalSkillObservationCycle({
          storage: input.storage,
          now: new Date(),
          signal: upgrade,
        });
      }).catch(() => {});
      return !upgrade.aborted;
    }),
  );
}

/**
 * The steps after convergence that write documents; neither failure blocks the cycle. Back links
 * (ADR-0852) run whenever no stage is in flight, before freshness, whose view sync harvests them.
 * Freshness runs after intake and convergence (ADR-0463) and only while convergence is parked, so
 * its commit never lands inside an ADR-0465 batch boundary. `null`: an upgrade is waiting.
 */
async function documentUpkeep(
  context: Parameters<typeof runDocumentFreshnessCycleByWriteRoute>[0]["context"],
  convergence: KnowledgeConvergenceStatus,
  upgradeWaiting: () => Promise<boolean>,
  compareBacklog: () => Promise<DecisionComparisonStepResult>,
): Promise<{
  comparedBacklog: DecisionComparisonStepResult;
  backLinks: BackLinkStepResult;
  freshness: DocumentFreshnessCycleResult;
} | null> {
  if (await upgradeWaiting()) return null;
  // ADR-0928: before back links, which write the lines its answers ask for.
  const comparedBacklog = await compareBacklog();
  if (await upgradeWaiting()) return null;
  const backLinks = await withProcessCostScope("back_links", () =>
    runBackLinkStep({ storage: context.storage, now: context.now, convergence }),
  ).catch((error: unknown): BackLinkStepResult => ({ status: "failed", message: String(error) }));
  if (await upgradeWaiting()) return null;
  const freshness: DocumentFreshnessCycleResult = documentFreshnessMayRun(convergence)
    ? await withProcessCostScope("freshness", () =>
        runDocumentFreshnessCycleByWriteRoute({ context }),
      ).catch((error: unknown): DocumentFreshnessCycleResult => {
        // ADR-0832: an abandoned scan yields the cycle; any other failure defers freshness.
        if (isUpgradePreemption(error)) throw error;
        return { status: "unavailable" };
      })
    : { status: "yielded" };
  return { comparedBacklog, backLinks, freshness };
}

/**
 * Every third cycle's freshness step before the other stages. Where an apply is a commit it only
 * observes and drafts, because a convergence batch may be open; in the store view it also applies.
 * `null`: this cycle's turn does not prepare.
 */
async function prepareDocumentFreshness(
  root: string,
  context: Parameters<typeof runDocumentFreshnessCycleByWriteRoute>[0]["context"],
): Promise<DocumentFreshnessCycleResult | null> {
  if (!(await reserveFreshnessPreparation(root))) return null;
  const observed = await readMaintenanceObservation(root, context.storage.manifest.projectId);
  return withProcessCostScope("freshness_prepare", () =>
    runReservedFreshnessCycle({
      context,
      maximumCandidates: 1,
      convergence: observed?.status ?? null,
    }),
  );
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

/**
 * What this cycle's freshness preparation found, once it finished. Every outcome after it carries
 * this; a cycle that a later stage fails has no outcome, only its error.
 */
interface KeptPreparation {
  freshnessPreparation?: DocumentFreshnessCycleResult;
}

async function runKnowledgeWorkerCycle(
  input: KnowledgeWorkerCycleInput,
  kept: KeptPreparation,
): Promise<KnowledgeWorkerCycleOutcome> {
  const root = input.storage.paths.repositoryRoot;
  // ADR-0561: the owner's repository hold stops every effect of the resident here. Nothing is
  // lost: queued owner turns and pending stages stay due until the owner releases the hold.
  if ((await readRepositoryHold(root)) !== null)
    return { status: "busy", reason: "repository_owner_hold" };
  if (!(await observeTerminalSkillsUnlessUpgradeWaits(input))) return yieldedToUpgrade;
  const signal = input.signal ?? new AbortController().signal;
  const liveWorkPending = input.liveWorkPending ?? foregroundWorkPending(root);
  const boundaries = workerCycleBoundaries(input);
  const { upgradeWaiting } = boundaries;
  const callsPerTurn = input.maximumProviderCallsPerTurn ?? Number.MAX_SAFE_INTEGER;
  // ADR-0881: owner-turn work runs before convergence in every turn and nearly always has a call to
  // make, so it holds a quantum of its own and cannot spend the one convergence needs.
  const ownerTurnQuantum = { remaining: callsPerTurn };
  const providerQuantum = { remaining: callsPerTurn };
  const callContext = {
    storage: input.storage,
    provider: input.provider,
    ...(input.executable === undefined ? {} : { executable: input.executable }),
    ...(input.admissionDirectory === undefined
      ? {}
      : { admissionDirectory: input.admissionDirectory }),
    signal,
    liveWorkPending,
  };
  const practiceContext = { ...callContext, providerQuantum, now: () => new Date() };
  const ownerTurnWork = (applyOwnerStatedInstructions?: () => Promise<unknown>) =>
    withProcessCostScope("owner_turns", () =>
      runOwnerTurnCaptureWork({
        ...callContext,
        applyOwnerStatedInstructions,
        providerQuantum: ownerTurnQuantum,
      }),
    );
  // ADR-0928: a failure keeps the decisions due and blocks nothing else in the cycle.
  const compareDecisions = (lane: DecisionComparisonLane) =>
    withProcessCostScope("decision_comparison", () =>
      runDecisionComparisonStep({
        context: { ...callContext, now: () => new Date() },
        lane,
        upgradeWaiting,
      }),
    ).catch((error: unknown): DecisionComparisonStepResult => ({
      status: "failed",
      message: String(error),
    }));
  // ADR-0610, ADR-0704: every later stage can write or commit here, so the cycle stops off the base
  // branch or on the owner's commits there. Owner-turn capture writes no repository bytes, so it
  // still runs: its queue holds 32 turns for a day, and an owner who stays off base must not lose
  // their rules or the plan items those turns carry. Every other stage stays due until then. Each
  // of its parts keeps its own failure in the result, which the cycle returns as every cycle does.
  const offBase = await checkoutBaseHold(root);
  if (offBase !== null)
    return { status: "busy", reason: `repository_${offBase}`, ownerTurns: await ownerTurnWork() };
  // ADR-0610: an older repository still tracks its host-local delegation; untrack it once.
  await keepConvergenceDelegationHostLocal(root).catch(() => undefined);
  // ADR-0660: under this host's retention turn, so the host-wide pace holds in full cycles too.
  await fullCycleRetentionSlice(input, liveWorkPending, signal, boundaries.at);
  const owner = input.owner === undefined ? null : await input.owner();
  if (owner !== null && owner.role !== "owner")
    return runNonOwnerCycle({
      storage: input.storage,
      owner,
      captureOwnerTurns: ownerTurnWork,
      observePractice: () => runPracticeLearningCycle(practiceContext, "observe"),
      upgradeWaiting,
    });
  const upgradePreemption =
    input.yieldToUpgrade === undefined ? {} : { yieldToUpgrade: input.yieldToUpgrade };
  const shared = {
    ...upgradePreemption,
    ...callContext,
    ...(input.sourceObservation === undefined
      ? {}
      : { sourceObservation: input.sourceObservation }),
    providerQuantum,
  };
  const contextFor = (storage: ProjectStorage) => convergenceRuntimeContext(shared, storage);
  const context = contextFor(input.storage);
  const freshnessContext = {
    ...upgradePreemption,
    ...callContext,
    signal: context.signal,
    liveWorkPending: context.liveWorkPending,
    now: () => new Date(),
    providerQuantum: context.providerQuantum!,
  };
  const result = await withRepositoryKnowledgeWorkerLock(root, async () => {
    const transaction = await materializationTransactionState(root);
    if (transaction === "busy") return MATERIALIZATION_BUSY;
    if (transaction === "recovery_required")
      return { outcomes: [], convergence: convergenceRecoveryStatus(input.storage) };
    if (await upgradeWaiting()) return YIELDED_TO_UPGRADE;
    const prepared = await prepareDocumentFreshness(root, freshnessContext);
    if (prepared !== null) kept.freshnessPreparation = prepared;
    if (preparationEndsCycle(prepared, context.providerQuantum!.remaining)) {
      const observed = await readMaintenanceObservation(root, input.storage.manifest.projectId);
      return {
        outcomes: [],
        convergence: observed?.status ?? (await inspectConvergenceDebt(input.storage)).status,
        freshness: prepared,
      };
    }
    if (await upgradeWaiting()) return YIELDED_TO_UPGRADE;
    await withProcessCostScope("retention", async () => {
      await compactConvergenceWorkspaces(input.storage);
      await compactConvergenceWorkforce(input.storage);
      await requeueStalledRepositoryKnowledgeJobs({
        repositoryRoot: root,
        events: input.storage.events,
      });
    });
    // Owner-turn capture (ADR-0467) runs first: it is small, bounded per cycle, and its result is
    // what the next prompt shows. Its failure leaves the queue for a later cycle and blocks nothing.
    if (await upgradeWaiting()) return YIELDED_TO_UPGRADE;
    const ownerTurns = await ownerTurnWork(
      ownerRuleApply(input.applyOwnerStatedInstructions, upgradeWaiting),
    );
    if (await upgradeWaiting()) return YIELDED_TO_UPGRADE;
    const comparedRequests = await compareDecisions("requested");
    if (await upgradeWaiting()) return YIELDED_TO_UPGRADE;
    await withProcessCostScope("practice", () =>
      runPracticeLearningCycle(practiceContext, "write"),
    );
    if (await upgradeWaiting()) return YIELDED_TO_UPGRADE;
    // Live work or a paused provider leaves change jobs queued instead of spending their attempts.
    const outcomes = await withProcessCostScope("change_review", async () =>
      (await changeReviewDeferred(context))
        ? []
        : processRepositoryKnowledgeJobs({
            repositoryRoot: root,
            events: input.storage.events,
            artifacts: input.storage.artifacts,
            workerId: input.workerId,
            maximumJobs: 1,
            host: createChangeReviewHost(context),
          }),
    );
    if (await upgradeWaiting()) return YIELDED_TO_UPGRADE;
    const delegation = await loadConvergenceDelegation(root);
    let convergence: KnowledgeConvergenceStatus;
    try {
      convergence = await withProcessCostScope("convergence", () =>
        processConvergenceByWriteRoute({
          storage: input.storage,
          workerId: input.workerId,
          writableEventSchemaVersion: input.storage.writableEventSchemaVersion ?? 1,
          host: (storage) => createConvergenceRuntimeHost(contextFor(storage)),
          maximumStages: stagesPerTurn(input.maximumStages, delegation),
          shouldStop: upgradeWaiting,
          ...convergenceStageTurn({
            now: Date.now,
            admitted: boundaries.at((stage) =>
              convergenceStageAdmitted(context, input.storage.events, stage),
            ),
            contended: input.shouldYield,
          }),
        }),
      );
    } catch (error) {
      const stopped = await convergenceStopReason(error, root);
      if (stopped === "busy") return MATERIALIZATION_BUSY;
      return {
        outcomes,
        convergence: convergenceRecoveryStatus(input.storage),
        ownerTurns,
        comparedRequests,
      };
    }
    const upkeep = await documentUpkeep(freshnessContext, convergence, upgradeWaiting, () =>
      compareDecisions("backlog"),
    );
    if (upkeep === null) return YIELDED_TO_UPGRADE;
    return { outcomes, convergence, ...upkeep, ownerTurns, comparedRequests };
  });
  if (result.status === "busy" || result.result === MATERIALIZATION_BUSY)
    return { status: "busy", ...kept };
  if (result.result === YIELDED_TO_UPGRADE) return { ...yieldedToUpgrade, ...kept };
  // ADR-0562 section 3: the recorded stop names its cause, such as the failed verification command.
  const convergence = result.result.convergence;
  await recordMaintenanceObservation({
    root,
    projectId: input.storage.manifest.projectId,
    status: await withStopCauseStatus(input.storage, convergence).catch(() => convergence),
    owner,
    source: "worker",
  });
  return { status: "processed", ...result.result, ...kept };
}

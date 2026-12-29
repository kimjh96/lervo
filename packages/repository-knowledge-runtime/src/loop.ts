import { measureProcessCost } from "@lervo/repository-knowledge";
import { readRepositoryHold } from "@lervo/repository-registry";
import { residentContinuityTurns } from "./resident-continuity-turns.js";
import { reportedRefresh, residentProjectionOffers } from "./resident-projection-refresh.js";
import { residentProgress, type ResidentStep } from "./resident-progress.js";
import { residentCycleHealth } from "./resident-cycle-health.js";
import { residentFullCycle } from "./resident-full-cycle.js";
import { residentActivity } from "./resident-activity.js";
import { residentFingerprint } from "./resident-fingerprint.js";
import { residentLocalWakeAt } from "./resident-local-wake.js";
import { besideCyclesDeadlines, startResidentWorkBesideCycles } from "./resident-beside-cycles.js";
import { residentWakeOffset } from "./resident-wake-offset.js";
import {
  readResidentCycleState,
  writeResidentCycleState,
  type ResidentCycleState,
} from "./resident-cycle-state.js";
import {
  residentCadence,
  residentNextCycleAt,
  residentReconcileDelay,
  runResidentCycle,
} from "./resident-cycle.js";
import {
  RESIDENT_PROJECTION_MAXIMUM_AGE_MILLISECONDS,
  residentProjectionRefresher,
} from "./resident-projection-fence.js";
import { residentDeadlines } from "./resident-deadlines.js";
import { residentHealthWriter } from "./resident-health-writer.js";
import { wireResidentWakes } from "./resident-wakes.js";
import { residentCycleTrigger } from "./resident-cycle-trigger.js";
import { ResidentStepError } from "./failure.js";
import type { AutonomousKnowledgeWorkerInput } from "./loop-options.js";
import type { ConvergenceOwnerVerdict } from "./convergence-owner-verdict.js";
import { residentOwnershipWakes } from "./resident-ownership-wakes.js";

/**
 * The fence a cycle reads before it runs, and the local due time it reads again after (ADR-0727).
 */
function residentObservers(
  storage: AutonomousKnowledgeWorkerInput["storage"],
  wakeOffsetMilliseconds: number,
  owner: ConvergenceOwnerVerdict | null,
) {
  const repositoryRoot = storage.paths.repositoryRoot;
  return {
    observe: () =>
      residentFingerprint({
        repositoryRoot,
        events: storage.events,
        paths: storage.paths,
        wakeOffsetMilliseconds,
        owner,
      }),
    observeLocalWake: () => residentLocalWakeAt(repositoryRoot, wakeOffsetMilliseconds),
  };
}

/**
 * The standalone host needs no Hub. Startup, event and repository wakeups, and an adaptive
 * reconciliation timer share one owner; an unchanged change fence skips the full cycle.
 */
export function startAutonomousKnowledgeWorker(
  input: AutonomousKnowledgeWorkerInput,
): () => Promise<void> {
  const { base, ceiling } = residentCadence(input);
  const activity = input.activity ?? residentActivity();
  const root = input.storage.paths.repositoryRoot;
  const wakeOffset = residentWakeOffset(input.storage.manifest.projectId);
  const controller = new AbortController();
  const signal =
    input.signal === undefined
      ? controller.signal
      : AbortSignal.any([input.signal, controller.signal]);
  let woken = false;
  let previous: ResidentCycleState | null | undefined;
  let failureStreak = 0;
  let verdict: ConvergenceOwnerVerdict | null = null;
  const health = residentHealthWriter({
    repositoryRoot: root,
    workerId: input.workerId,
    signal,
    onFailure: (error) => input.onFailure(error, "resident_state"),
  });
  const progress = residentProgress(Date.now);
  const deadlines = residentDeadlines(
    {
      reconcile: () => cycle(),
      continuity: () => void continuityTurns.run(),
      // During a cycle only the age bound applies; the cycle's own offer follows its changes.
      projection: () => projection.offer({ ageOnly: trigger.running() !== null }),
      ...besideCyclesDeadlines(() => beside),
    },
    (name) => input.onFailure(refusedDeadline(name), "schedule"),
  );
  // The observation in flight, so a fence event its own write caused compares with its verdict.
  let observing: Promise<unknown> = Promise.resolve();
  const observeOwnership = async () => {
    if (input.ownership === undefined) return null;
    const observation = input.ownership.observe();
    observing = observation.catch(() => undefined);
    const was = verdict?.role ?? null;
    verdict = await observation;
    // ADR-0478, ADR-0602: a takeover makes a due renewal this host's to write, so continuity
    // turns at once instead of polling while it waits for an owner.
    if (verdict.role === "owner" && was !== null && was !== "owner")
      void continuityTurns.run({ force: true });
    if (verdict.role !== "owner") fullCycle.abandon();
    return verdict;
  };
  const fullCycle = residentFullCycle(input, { signal, activity, health, verdict: () => verdict });
  // ADR-0561: while the owner holds the repository, the resident applies nothing there: the cycle
  // returns before any stage, and continuity and publication, which commit, push, and renew, wait.
  const repositoryHeld = async () => (await readRepositoryHold(root)) !== null;
  // One reconciliation at a time, whether its deadline or the cycle asks for it.
  const continuityTurns = residentContinuityTurns({
    continuity: input.continuity,
    signal,
    held: repositoryHeld,
    cycleRunning: () => trigger.running() !== null,
    progress,
    onDue: (at) => deadlines.set("continuity", at),
    onFailure: (error) => input.onFailure(error, "continuity"),
  });
  const reconcileContinuity = () => continuityTurns.run();
  let held = false;
  const refresher = residentProjectionRefresher({
    repositoryRoot: root,
    events: input.storage.events,
    enabled: input.refreshHealth !== undefined,
    signal,
    refresh: reportedRefresh(input.refreshHealth, progress, signal, input.onFailure),
    residentState: () => `${health.state()}\0${health.reason() ?? ""}`,
    held: () => held,
    maximumAgeMilliseconds:
      input.projectionMaximumAgeMilliseconds ?? RESIDENT_PROJECTION_MAXIMUM_AGE_MILLISECONDS,
  });
  // One refresh at a time; the cycle's own offer and the age bound's share it.
  const projection = residentProjectionOffers({
    refresher,
    signal,
    onDue: (at) => deadlines.set("projection", at),
  });
  const runOnce = async (step: ResidentStep) => {
    previous ??= await readResidentCycleState(root);
    if (woken && previous !== null) previous = { ...previous, idleStreak: 0 };
    woken = false;
    // Continuity is rate-limited internally and never blocks the cycle; its findings are state.
    await reconcileContinuity();
    step.moved();
    const observedOwner = await observeOwnership();
    step.moved();
    const observedPrevious = previous;
    const { value: cycle, cost } = await measureProcessCost(() =>
      runResidentCycle({
        repositoryRoot: root,
        previous: observedPrevious,
        now: Date.now,
        ...residentObservers(input.storage, wakeOffset, observedOwner),
        runFull: () => fullCycle.run(step),
      }),
    );
    step.moved();
    held = cycle.state.lastResult === "held";
    const cycleHealth = residentCycleHealth(cycle, {
      state: health.state(),
      reason: health.reason(),
    });
    health.report(cycleHealth.state, cycleHealth.reason);
    if (cycle.outcome.kind === "completed") input.onCycle?.(cycle.outcome.result, cost);
    else if (cycle.outcome.kind === "failed" && !signal.aborted)
      input.onFailure(cycle.outcome.error, "convergence");
    await keepOwnerLocalBase(input, verdict, signal, repositoryHeld);
    step.moved();
    await health.settled();
    projection.offer();
    const now = Date.now();
    const at = residentNextCycleAt({
      now,
      cycle,
      unverifiable: observedOwner?.role === "unverifiable",
      baseMilliseconds: base,
      ceilingMilliseconds: ceiling,
    });
    previous = {
      ...cycle.state,
      lastObservedAt: new Date(cycle.observedAt).toISOString(),
      // ADR-0602: none when only a change can give it work.
      nextReconcileAt: Number.isFinite(at) ? new Date(at).toISOString() : null,
    };
    // The file is a rebuildable projection; losing it costs one full cycle after a restart.
    await writeResidentCycleState(root, previous).catch(() => undefined);
    return at;
  };
  // One cycle; ADR-0602: Infinity clears the deadline, so only a change or a due time wakes it.
  const runCycle = async () => {
    deadlines.set("reconcile", null);
    const step = progress.begin();
    let at: number;
    try {
      at = await runOnce(step);
      failureStreak = 0;
    } catch (error) {
      step.moved();
      if (!signal.aborted) input.onFailure(error, "convergence");
      health.report("attention", "knowledge_resident_cycle_failed");
      failureStreak = Math.min(failureStreak + 1, 64);
      at = nextAfterFailures(failureStreak, { base, ceiling });
      await health.settled();
      projection.offer();
    } finally {
      step.end();
    }
    if (!signal.aborted) deadlines.set("reconcile", at);
    beside.afterCycle();
    // A continuity turn that met this cycle's own lock runs once the cycle has fully ended.
    setImmediate(() => continuityTurns.afterCycle());
  };
  const trigger = residentCycleTrigger({
    signal,
    debounceMilliseconds: input.wakeDebounceMilliseconds ?? 30_000,
    run: () => activity.cycle(runCycle),
    onWake: () => {
      woken = true;
      failureStreak = 0;
    },
  });
  const cycle = trigger.cycle;
  const beside = startResidentWorkBesideCycles(input, {
    signal,
    held: repositoryHeld,
    cycleRunning: () => trigger.running() !== null,
    setDeadline: (name, at) => deadlines.set(name, at),
    wake: trigger.schedule,
  });
  const ownsQueue = () => verdict === null || verdict.role === "owner";
  const wakes = wireResidentWakes({
    storage: input.storage,
    ...(input.subscribe === undefined ? {} : { subscribe: input.subscribe }),
    ownsQueue,
    projection: input.refreshHealth !== undefined,
    onChange: trigger.schedule,
    // A projection input written by another process offers a refresh at once.
    onProjectionInput: () => {
      if (trigger.running() === null) projection.offer();
    },
    // A release wakes a held resident like an event.
    onHoldStore: () => {
      // A change during a cycle is re-checked after it, since the cycle read the hold already.
      if (trigger.running() !== null) {
        trigger.again();
        return;
      }
      if (held)
        repositoryHeld().then(
          (still) => {
            if (!still && held && !signal.aborted) {
              held = false;
              trigger.schedule();
            }
          },
          (error) => input.onFailure(error, "repository_hold"),
        );
    },
    // An owner fence another process rewrote, or an admission record that stopped waiting.
    ...residentOwnershipWakes({
      root,
      signal,
      trigger,
      verdict: () => verdict,
      observing: () => observing,
      observeOwnership,
      onFailure: (error) => input.onFailure(error, "ownership"),
    }),
    onDecisionStore: () => beside.decisionStoreChanged(),
    // ADR-0602: a host policy, owner-host or provider pause change reconciles at once.
    continuityInputs: input.continuity?.inputPaths() ?? [],
    onContinuityInput: () => void continuityTurns.run(),
  });
  health.report("idle", null);
  deadlines.set("projection", refresher.nextDueAt());
  void cycle();
  return async () => {
    controller.abort();
    deadlines.stop();
    trigger.stop();
    await wakes.stop();
    await trigger.running();
    await beside.settled();
    await projection.settled();
    await continuityTurns.settled();
    deadlines.stop();
    await health.stop();
  };
}

/** The timer refused a deadline that would have fired at once, again and again (ADR-0602). */
const refusedDeadline = (name: string) =>
  new ResidentStepError(
    "resident_deadline_in_past",
    `The resident's ${name} deadline came back in the past.`,
  );

/**
 * ADR-0595: a cycle that keeps failing backs off like an idle one instead of retrying at the base
 * cadence; a wakeup or a successful cycle resets the streak.
 */
function nextAfterFailures(failures: number, cadence: { base: number; ceiling: number }): number {
  const now = Date.now();
  const delay = residentReconcileDelay({
    idleStreak: failures,
    now,
    earliestAvailableAt: null,
    baseMilliseconds: cadence.base,
    ceilingMilliseconds: cadence.ceiling,
  });
  return now + delay;
}

/** ADR-0704: the owner keeps the checkout's base branch at its remote copy after each cycle. */
async function keepOwnerLocalBase(
  input: AutonomousKnowledgeWorkerInput,
  verdict: ConvergenceOwnerVerdict | null,
  signal: AbortSignal,
  held: () => Promise<boolean>,
): Promise<void> {
  if (input.keepLocalBase === undefined || verdict?.role !== "owner" || signal.aborted) return;
  if (await held()) return;
  await input.keepLocalBase().catch((error) => input.onFailure(error, "local_base"));
}

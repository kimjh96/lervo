import { statSync } from "node:fs";
import { resolve } from "node:path";

import { applyStoredInstructionCandidates } from "./durable-instruction-auto-apply.js";
import { ensureHostTerminalRuntime } from "./terminal-runtime.js";
import { resolveProjectPaths } from "@lervo/project";
import type { ProjectStorage } from "@lervo/project-storage";
import { terminalHookRuntimeStorePath } from "@lervo/repository-knowledge";
import {
  defaultNodeFleetRegistryPath,
  defaultRepositoryRegistryPath,
} from "@lervo/repository-registry";
import {
  localBaseKeeper,
  acquireHostKnowledgeResidentLock,
  CONVERGENCE_DELEGATION_PATH,
  defaultConvergenceContinuityPolicyPath,
  watchFiles,
  hostKnowledgeResidentLockPath,
  hostKnowledgeResidentStatusPath,
  startAutonomousKnowledgeWorker,
  type AgentMemoryCanonResult,
  type AgentMemoryGroundResult,
  type DecisionComparisonPassResult,
  type HostKnowledgeResidentLock,
  type HostResidentRepository,
  type ResidentActivity,
  type RunResidentJudgment,
} from "@lervo/repository-knowledge-runtime";

import {
  activateLocalEventWriter,
  type LocalEventWriterActivation,
} from "./event-writer-activation-stage.js";
import {
  createKnowledgeConvergenceContinuity,
  createKnowledgeConvergenceOwnership,
} from "./knowledge-convergence-ownership.js";
import {
  hostResidentCandidates,
  type ResidentProvider,
} from "./knowledge-host-resident-candidates.js";
import { residentHealthRefresh } from "./resident-health-refresh.js";
import type { HostResidentFailureSubject } from "./knowledge-worker-failure.js";
import type { RefreshProjections } from "./resident-projection-process.js";
import { hostResidentStatusWriter } from "./knowledge-host-status-writer.js";
import { watchStandbyHolder } from "./knowledge-host-standby-watch.js";
import { hostResidentAdmission, type HeldResident } from "./knowledge-host-resident-admission.js";
import { refreshRelationWebWithCatalog } from "./relation-web-catalog.js";

/**
 * ADR-0602: a standby host resident retries the host lock when the holder's presence closes. Only
 * a holder of an earlier release, which records no presence, is retried after this. An active
 * one never rescans on a timer; it rescans when a registry, policy, delegation or the terminal
 * runtime pointer changes, and at a held checkout's retry time. Its status is written only on
 * change, and its process presence proves it runs.
 */
export const HOST_RESIDENT_SCAN_MILLISECONDS = 5 * 60_000;

interface RunningResident {
  storage: ProjectStorage;
  stop: () => Promise<void>;
}

/** What the host status says of each repository a scan found: served, held, or left to another. */
function observedRepositories(
  candidates: Awaited<ReturnType<typeof hostResidentCandidates>>,
  held: ReadonlyMap<string, HeldResident>,
): HostResidentRepository[] {
  return [
    ...[...candidates.wanted.keys()].map((root): HostResidentRepository => {
      const hold = held.get(root);
      return hold === undefined
        ? { repositoryRoot: root, state: "serving", reason: null, detail: null }
        : { repositoryRoot: root, state: "held", reason: hold.reason, detail: hold.detail };
    }),
    ...candidates.nodeServed.map((root): HostResidentRepository => ({
      repositoryRoot: root,
      state: "node_served",
      reason: null,
      detail: null,
    })),
    ...candidates.notEnrolled.map((root): HostResidentRepository => ({
      repositoryRoot: root,
      state: "not_enrolled",
      reason: null,
      detail: null,
    })),
  ].sort((left, right) => (left.repositoryRoot < right.repositoryRoot ? -1 : 1));
}

/**
 * What every resident shares with its host: the count of cycles, the process that judges, and the
 * reports, each named with the repository it is about.
 */
function sharedWithHost(
  root: string,
  host: Pick<
    HostKnowledgeResidentsInput,
    | "activity"
    | "judge"
    | "onCycle"
    | "onMemoryCheck"
    | "onDecisionComparison"
    | "onMemoryGround"
    | "onFailure"
  >,
): Pick<
  Parameters<typeof startAutonomousKnowledgeWorker>[0],
  | "activity"
  | "judge"
  | "onCycle"
  | "onMemoryCheck"
  | "onDecisionComparison"
  | "onMemoryGround"
  | "onFailure"
> {
  return {
    ...(host.activity === undefined ? {} : { activity: host.activity }),
    judge: host.judge,
    onCycle: (result, cost) => host.onCycle?.(root, result, cost),
    onMemoryCheck: (result) => host.onMemoryCheck?.(root, result),
    onDecisionComparison: (result) => host.onDecisionComparison?.(root, result),
    onMemoryGround: (result) => host.onMemoryGround?.(root, result),
    onFailure: (error, subject) => host.onFailure(root, error, subject),
  };
}

interface HostKnowledgeResidentsInput {
  provider: ResidentProvider | null;
  launch?: "service" | "manual";
  /** `cost` holds counts, scope names, and timings only; it carries no path or argument. */
  onCycle?: (root: string, result: unknown, cost: unknown) => void;
  /** A pass of the check of agents' memory against the owner rules, beside the cycles (ADR-0973). */
  onMemoryCheck?: (root: string, result: AgentMemoryCanonResult) => void;
  /** A pass of the comparison of decision records, beside the cycles (ADR-1065). */
  onDecisionComparison?: (root: string, result: DecisionComparisonPassResult) => void;
  /** A pass of the judgment of memory whose ground moved, beside the cycles (ADR-1071). */
  onMemoryGround?: (root: string, result: AgentMemoryGroundResult) => void;
  onFailure: (root: string, error: unknown, subject: HostResidentFailureSubject) => void;
  /** Refreshes one repository's projections off this event loop; absent refreshes none. */
  refreshProjections?: RefreshProjections;
  /** Runs the judgments beside the cycles off this event loop; absent runs them on it (ADR-1147). */
  judge?: RunResidentJudgment;
  /** Counts the cycles of every repository this process serves. */
  activity?: ResidentActivity;
  scanMilliseconds?: number;
  activate?: (root: string) => Promise<LocalEventWriterActivation>;
  now?: () => Date;
  materializeRuntime?: () => Promise<unknown>;
  /** Test seam: the terminal runtime store whose pointer a rescan repairs. */
  runtimeStore?: string;
}

/** A failure of the host's own work, which belongs to no checkout. */
const scanFailed = (input: HostKnowledgeResidentsInput) => (error: unknown) =>
  input.onFailure("", error, "host_scan");

/**
 * ADR-0469 host resident, with ADR-0470 admission: one process keeps a knowledge resident for
 * every repository this host knows that is not served by its own Node. A checkout whose event
 * writer is older than the resident's schema is activated automatically when it is local-only;
 * otherwise it is held with a heartbeat that names the cause, and retried on every scan. Only one
 * host resident serves a host; another one waits on standby.
 */
export function startHostKnowledgeResidents(
  input: HostKnowledgeResidentsInput,
): () => Promise<void> {
  const workerId = `cli-host-${process.pid}`;
  const activate = input.activate ?? ((root: string) => activateLocalEventWriter(root));
  const now = input.now ?? (() => new Date());
  const startedAt = now().toISOString();
  const statusPath = hostKnowledgeResidentStatusPath();
  const lockPath = hostKnowledgeResidentLockPath();
  const residents = new Map<string, RunningResident>();
  const held = new Map<string, HeldResident>();
  let observed: HostResidentRepository[] = [];
  const scanProgress: {
    startedAt: string | null;
    completedAt: string | null;
    repositoryRoot: string | null;
  } = {
    startedAt: null,
    completedAt: null,
    repositoryRoot: null,
  };
  let lock: HostKnowledgeResidentLock | null = null;
  let stopped = false;
  let scanning: Promise<void> = Promise.resolve();
  const status = hostResidentStatusWriter({
    path: statusPath,
    startedAt,
    launch: input.launch ?? "manual",
    now,
    onFailure: scanFailed(input),
  });
  const presenceToken = status.presenceToken;
  const writeStatus = () =>
    stopped
      ? Promise.resolve()
      : status.write({
          role: lock?.acquired === true ? "active" : "standby",
          repositories: observed,
          scan: { ...scanProgress },
        });

  const startResident = (root: string, storage: ProjectStorage, provider: ResidentProvider) => {
    // A stale web keeps its previous catalog; the lifecycle never treats it as a failure.
    void refreshRelationWebWithCatalog(root, now()).catch(() => undefined);
    const stop = startAutonomousKnowledgeWorker({
      storage,
      workerId,
      provider,
      ownership: createKnowledgeConvergenceOwnership(storage, provider),
      continuity: createKnowledgeConvergenceContinuity(storage),
      applyOwnerStatedInstructions: () =>
        applyStoredInstructionCandidates({
          repositoryRoot: storage.paths.repositoryRoot,
          now: () => new Date(),
        }),
      keepLocalBase: localBaseKeeper(storage.paths.repositoryRoot),
      ...residentHealthRefresh({ root, storage, now, refresh: input.refreshProjections }),
      ...sharedWithHost(root, input),
    });
    residents.set(root, { storage, stop });
  };

  const admission = hostResidentAdmission({
    held,
    workerId,
    activate,
    now,
    onFailure: input.onFailure,
  });

  const release = async (root: string) => {
    const resident = residents.get(root);
    residents.delete(root);
    if (resident !== undefined) await resident.stop().finally(() => resident.storage.close());
    const hold = held.get(root);
    held.delete(root);
    await hold?.stop();
  };

  const scan = async () => {
    scanProgress.startedAt = now().toISOString();
    scanProgress.repositoryRoot = null;
    if (lock?.acquired !== true) {
      const token = await presenceToken;
      lock =
        lockPath === null
          ? { acquired: false, holderPid: null, holderPresence: null }
          : await acquireHostKnowledgeResidentLock(lockPath, process.pid, undefined, token);
      if (!lock.acquired) {
        observed = [];
        await writeStatus();
        return;
      }
    }
    await (
      input.materializeRuntime ?? (() => ensureHostTerminalRuntime({ authority: "repair" }))
    )().catch(scanFailed(input));
    const candidates = await hostResidentCandidates(input.provider);
    for (const root of new Set([...residents.keys(), ...held.keys()]))
      if (!candidates.wanted.has(root)) await release(root);
    for (const [root, provider] of candidates.wanted) {
      if (stopped || residents.has(root)) continue;
      scanProgress.repositoryRoot = root;
      await admission.serve(root, (storage) => startResident(root, storage, provider));
    }
    observed = observedRepositories(candidates, held);
    scanProgress.completedAt = now().toISOString();
    scanProgress.repositoryRoot = null;
    await writeStatus();
  };
  // ADR-0602: the inputs a scan reads are watched, and the next scan is armed only for a held
  // checkout's retry time or, on standby, the lock retry. The watch stays armed across scans, so
  // a change while a scan runs queues the next one; a new path set is armed before the old one
  // is closed, and a newly watched file changed since its scan began rescans at once.
  let inputs: { stop(): void } | null = null;
  let watched = new Set<string>();
  let next: ReturnType<typeof setTimeout> | null = null;
  let scanStartedAt = 0;
  const watchInputs = () => {
    const paths = [
      ...[
        defaultRepositoryRegistryPath,
        defaultNodeFleetRegistryPath,
        () => defaultConvergenceContinuityPolicyPath(),
        () => resolve(input.runtimeStore ?? terminalHookRuntimeStorePath(), "current.json"),
        () => lockPath,
      ].flatMap((path) => {
        try {
          const value = path();
          return value === null ? [] : [value];
        } catch {
          return [];
        }
      }),
      ...[...residents.keys(), ...held.keys()].map((root) =>
        resolve(root, CONVERGENCE_DELEGATION_PATH),
      ),
      // ADR-0602: a held checkout's writer coordinate, which an activation elsewhere rewrites.
      ...[...held.keys()].map((root) => resolveProjectPaths(root).eventContract),
    ];
    const wanted = new Set(paths);
    if (wanted.size === watched.size && [...wanted].every((path) => watched.has(path))) return;
    const added = [...wanted].filter((path) => !watched.has(path));
    const armed = watchFiles([...wanted], rescan, scanFailed(input));
    inputs?.stop();
    inputs = armed;
    watched = wanted;
    // A file first watched now may have changed after the scan read it.
    if (
      added.some((path) => {
        try {
          return statSync(path).mtimeMs >= scanStartedAt;
        } catch {
          return false;
        }
      })
    )
      rescan();
  };
  let holderExit: (() => void) | null = null;
  const armNext = () => {
    if (next !== null) clearTimeout(next);
    next = null;
    holderExit?.();
    holderExit = null;
    if (stopped) return;
    // ADR-0602: on standby, the holder's exit or release is the signal to try the lock again.
    if (lock?.acquired === false && lock.holderPresence !== null) {
      holderExit = watchStandbyHolder({
        holderPresence: lock.holderPresence,
        provider: input.provider,
        onExit: rescan,
        onFailure: scanFailed(input),
      });
      return;
    }
    const retries = [...held.values()]
      .map((entry) => entry.retryAt)
      .filter((at) => Number.isFinite(at));
    const at =
      lock?.acquired !== true
        ? now().getTime() + (input.scanMilliseconds ?? HOST_RESIDENT_SCAN_MILLISECONDS)
        : retries.length === 0
          ? null
          : Math.min(...retries);
    if (at !== null) next = setTimeout(rescan, Math.max(0, at - now().getTime()));
  };
  let queued = false;
  function rescan() {
    // Changes that arrive before the queued scan starts are covered by it.
    if (queued) return;
    queued = true;
    scanning = scanning
      .then(() => {
        queued = false;
        scanStartedAt = Date.now() - 1_000;
        return scan();
      })
      .catch(scanFailed(input))
      .finally(() => {
        if (stopped) return;
        watchInputs();
        armNext();
      });
  }
  watchInputs();
  rescan();
  return async () => {
    stopped = true;
    inputs?.stop();
    if (next !== null) clearTimeout(next);
    holderExit?.();
    await scanning;
    await Promise.all([...new Set([...residents.keys(), ...held.keys()])].map(release));
    if (lock?.acquired === true) await lock.release();
    status.release();
  };
}

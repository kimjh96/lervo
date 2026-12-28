// ADR-0973: when the resident checks agents' memory against the owner rules. It runs beside full
// cycles, because it only waits for answers from the provider: inside a cycle it held the host's one
// slot while it waited, so its pace followed how often cycles came, not how fast lessons are written.
import { openKnowledgeStoreStorage, watchKnowledgeStoreChanges } from "@lervo/project-storage";

import type { AgentMemoryCanonResult } from "./agent-memory-canon.js";
import { runAgentMemoryStep } from "./agent-memory-step-failures.js";
import { foregroundWorkPending } from "./foreground-admission.js";
import { agentMemoryWritable } from "./knowledge-store-writability.js";
import type { AutonomousKnowledgeWorkerInput } from "./loop-options.js";
import { retentionFailureBackoff, retentionStartDelay } from "./resident-retention.js";

/** A pause, a missing delegation, or a spent ceiling lasts minutes at least. */
const DEFERRED_RETRY_MILLISECONDS = 5 * 60_000;
/** The next pass only reads again what is due; the pace of calls belongs to the pass. */
const NEXT_PASS_MILLISECONDS = 1_000;
/**
 * ADR-1079: how long after a change in the knowledge store a pass looks for a lesson just written
 * or just read. Changes come about ten a minute while agents work, so one pass takes in many.
 */
const CHANGED_PASS_MILLISECONDS = 60_000;

export interface ResidentMemoryCanon {
  /** One pass at a time; a call while one runs joins it. */
  run(): Promise<void>;
  /** Arms a pass for what the last cycle or the agents left, unless one runs or is armed. */
  arm(): void;
  /** Arms a pass for a change in the knowledge store; one during a pass is looked at after it. */
  changed(): void;
  settled(): Promise<void>;
}

export function residentMemoryCanon(input: {
  /** One pass; null when the store takes no write from this host. */
  check: () => Promise<AgentMemoryCanonResult | null>;
  /** ADR-0561: a held repository takes no effect; its release runs a cycle, which arms again. */
  held: () => Promise<boolean>;
  setDeadline: (at: number) => void;
  onCheck: (result: AgentMemoryCanonResult) => void;
  onFailure: (error: unknown) => void;
  stopped: () => boolean;
  now?: () => number;
  startDelay?: () => number;
}): ResidentMemoryCanon {
  const now = input.now ?? Date.now;
  const startDelay = input.startDelay ?? (() => retentionStartDelay());
  let running: Promise<void> | null = null;
  let armed = false;
  let changedDuringPass = false;
  let failures = 0;
  const armIn = (milliseconds: number) => {
    if (input.stopped()) return;
    armed = true;
    input.setDeadline(now() + milliseconds);
  };
  const pass = async () => {
    try {
      if (await input.held()) return;
      const result = await input.check();
      failures = 0;
      if (result === null) return;
      // A pass that found no gap in its whole time did nothing and is reported for that.
      const putOff = result.noGap > 0 || result.ended === "deferred";
      if (putOff || result.calls + result.checked + result.failed > 0) input.onCheck(result);
      if (result.ended === "time_spent") armIn(NEXT_PASS_MILLISECONDS);
      if (result.ended === "deferred") armIn(DEFERRED_RETRY_MILLISECONDS);
    } catch (error) {
      if (input.stopped()) return;
      failures = Math.min(failures + 1, 64);
      input.onFailure(error);
      armIn(retentionFailureBackoff(failures));
    }
  };
  return {
    run() {
      armed = false;
      running ??= pass().finally(() => {
        running = null;
        if (changedDuringPass && !armed) armIn(CHANGED_PASS_MILLISECONDS);
        changedDuringPass = false;
      });
      return running;
    },
    arm() {
      if (running === null && !armed) armIn(startDelay());
    },
    changed() {
      if (running !== null) changedDuringPass = true;
      else if (!armed) armIn(CHANGED_PASS_MILLISECONDS);
    },
    settled: () => running ?? Promise.resolve(),
  };
}

/** The resident's composition: the checkout's own store, provider, and failure record. */
export function startResidentMemoryCanon(
  worker: AutonomousKnowledgeWorkerInput,
  wiring: {
    signal: AbortSignal;
    held: () => Promise<boolean>;
    setDeadline: (at: number) => void;
  },
): ResidentMemoryCanon {
  const { signal } = wiring;
  const root = worker.storage.paths.repositoryRoot;
  let watching = false;
  // From the first pass on, before it reads the entries, so no change after that read is missed.
  const watchStore = (directory: string | undefined) => {
    if (watching || directory === undefined || signal.aborted) return;
    watching = true;
    const stop = watchKnowledgeStoreChanges(directory, () => canon.changed());
    signal.addEventListener("abort", stop, { once: true });
  };
  const pass = async () => {
    const store = await openKnowledgeStoreStorage(root);
    try {
      if (!agentMemoryWritable(store)) return null;
      watchStore(store.directory);
      // Loaded only here, so the hook bundle never carries the check (ADR-0542).
      const { checkAgentMemoryAgainstCanon } = await import("./agent-memory-canon.js");
      return await checkAgentMemoryAgainstCanon(
        {
          storage: worker.storage,
          provider: worker.provider,
          ...(worker.executable === undefined ? {} : { executable: worker.executable }),
          ...(worker.admissionDirectory === undefined
            ? {}
            : { admissionDirectory: worker.admissionDirectory }),
          signal,
          liveWorkPending: foregroundWorkPending(root),
          now: () => new Date(),
        },
        store,
      );
    } finally {
      await store.close();
    }
  };
  const canon = residentMemoryCanon({
    held: wiring.held,
    setDeadline: wiring.setDeadline,
    onCheck: (result) => worker.onMemoryCheck?.(result),
    onFailure: worker.onFailure,
    stopped: () => signal.aborted,
    async check() {
      let failure: { error: unknown } | null = null;
      const run = () =>
        pass().catch((error: unknown) => {
          // What a stop cut short is no failure of the step.
          if (signal.aborted) return null;
          failure = { error };
          throw error;
        });
      const result = await runAgentMemoryStep({
        root,
        step: "canon",
        now: new Date(),
        run,
        unkept: (step, why) =>
          worker.onFailure(new Error(`agent_memory_step_unkept: ${step}: ${why}`)),
      });
      if (failure !== null) throw (failure as { error: unknown }).error;
      return result ?? null;
    },
  });
  return canon;
}

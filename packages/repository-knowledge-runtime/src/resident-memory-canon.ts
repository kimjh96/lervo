// ADR-0973: when the resident checks agents' memory against the owner rules. It runs beside full
// cycles, because it only waits for answers from the provider: inside a cycle it held the host's one
// slot while it waited, so its pace followed how often cycles came, not how fast lessons are written.
import { existsSync } from "node:fs";

import { knowledgeStoreDirectoryOf, watchKnowledgeStoreChanges } from "@lervo/project-storage";

import type { AgentMemoryCanonResult } from "./agent-memory-canon.js";
import type { AutonomousKnowledgeWorkerInput } from "./loop-options.js";
import { residentJudgment } from "./resident-judgments.js";
import { residentPasses, type ResidentPasses } from "./resident-passes.js";

/** A pause, a missing delegation, or a spent ceiling lasts minutes at least. */
const DEFERRED_RETRY_MILLISECONDS = 5 * 60_000;
/** The next pass only reads again what is due; the pace of calls belongs to the pass. */
const NEXT_PASS_MILLISECONDS = 1_000;
/**
 * ADR-1079: how long after a change in the knowledge store a pass looks for a lesson just written
 * or just read. Changes come about ten a minute while agents work, so one pass takes in many.
 */
const CHANGED_PASS_MILLISECONDS = 60_000;

export function residentMemoryCanon(input: {
  /** One pass; null when the store takes no write from this host. */
  check: () => Promise<AgentMemoryCanonResult | null>;
  held: () => Promise<boolean>;
  setDeadline: (at: number) => void;
  onCheck: (result: AgentMemoryCanonResult) => void;
  onFailure: (error: unknown) => void;
  stopped: () => boolean;
  now?: () => number;
  startDelay?: () => number;
}): ResidentPasses {
  const { check, onCheck, ...resident } = input;
  return residentPasses({
    ...resident,
    newWorkMilliseconds: CHANGED_PASS_MILLISECONDS,
    async pass() {
      const result = await check();
      if (result === null) return null;
      // A pass that found no gap in its whole time did nothing and is reported for that.
      const putOff = result.noGap > 0 || result.ended === "deferred";
      if (putOff || result.calls + result.checked + result.failed > 0) onCheck(result);
      if (result.ended === "time_spent")
        return { inMilliseconds: NEXT_PASS_MILLISECONDS, orSooner: false };
      if (result.ended === "deferred")
        return { inMilliseconds: DEFERRED_RETRY_MILLISECONDS, orSooner: false };
      return null;
    },
  });
}

/** The resident's composition: the checkout's own store, provider, and failure record. */
export function startResidentMemoryCanon(
  worker: AutonomousKnowledgeWorkerInput,
  wiring: {
    signal: AbortSignal;
    held: () => Promise<boolean>;
    setDeadline: (at: number) => void;
  },
): ResidentPasses {
  const { signal } = wiring;
  let watching = false;
  // Before a pass reads the entries, so no change after that read is missed; and after one, which may
  // have made the project's store.
  const watchStore = async () => {
    if (watching) return;
    // Why it could not be read is told by the pass, which reads the same manifest to open the store.
    const directory = await knowledgeStoreDirectoryOf(worker.storage.paths.repositoryRoot).catch(
      () => null,
    );
    if (directory === null || !existsSync(directory) || signal.aborted) return;
    watching = true;
    const stop = watchKnowledgeStoreChanges(directory, () => canon.hurry());
    signal.addEventListener("abort", stop, { once: true });
  };
  const canon = residentMemoryCanon({
    held: wiring.held,
    setDeadline: wiring.setDeadline,
    onCheck: (result) => worker.onMemoryCheck?.(result),
    onFailure: (error) => worker.onFailure(error, "memory_canon"),
    stopped: () => signal.aborted,
    async check() {
      await watchStore();
      const result = await residentJudgment(worker, "memory_canon", signal);
      await watchStore();
      return result;
    },
  });
  return canon;
}

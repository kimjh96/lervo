import type { KnowledgeWorkerCycleInput } from "./worker-cycle-contract.js";

/**
 * The questions a worker cycle asks between its steps. Each is asked only at a boundary, so asking
 * it also tells the caller that the cycle moved.
 */
export function workerCycleBoundaries(input: KnowledgeWorkerCycleInput) {
  const at =
    <Asked extends unknown[]>(
      question: (...asked: Asked) => Promise<boolean>,
    ): ((...asked: Asked) => Promise<boolean>) =>
    (...asked) => {
      input.onBoundary?.();
      return question(...asked);
    };
  return {
    at,
    /** ADR-0574: an upgrade waits for the host's full-cycle admission. */
    upgradeWaiting: at(async () => (await input.yieldToUpgrade?.()) ?? false),
  };
}

// The resident's work that runs beside its full cycles and never waits for their one slot on the
// Mac: the retention slices (ADR-0660), the reading of the day's CI runs (ADR-0962), the check of
// agents' memory against the owner rules (ADR-0973), the comparison of decision records (ADR-1065),
// and the judgment of memory whose ground moved (ADR-1071). It decides only when each is armed
// around a cycle; each owns its own work, retries, and failures.
import type { AutonomousKnowledgeWorkerInput } from "./loop-options.js";
import { startResidentCiReading } from "./resident-ci-reading.js";
import type { ResidentDeadline } from "./resident-deadlines.js";
import { startResidentDecisionComparison } from "./resident-decision-comparison.js";
import { startResidentMemoryCanon } from "./resident-memory-canon.js";
import { startResidentMemoryGround } from "./resident-memory-ground.js";
import { startResidentRetention } from "./resident-retention.js";

type BesideDeadline = Extract<
  ResidentDeadline,
  "retention" | "ci_runs" | "memory_canon" | "decision_comparison" | "memory_ground"
>;

export interface ResidentWorkBesideCycles {
  /** What runs when each one's deadline comes. */
  handlers: Record<BesideDeadline, () => void>;
  afterCycle(): void;
  /** The store checkouts ask in changed: a commit asked, or the comparison itself wrote there. */
  decisionStoreChanged(): void;
  settled(): Promise<void>;
}

/** The timer's handlers for work the resident composes only after the timer itself. */
export function besideCyclesDeadlines(
  beside: () => ResidentWorkBesideCycles,
): Record<BesideDeadline, () => void> {
  return {
    retention: () => beside().handlers.retention(),
    ci_runs: () => beside().handlers.ci_runs(),
    memory_canon: () => beside().handlers.memory_canon(),
    decision_comparison: () => beside().handlers.decision_comparison(),
    memory_ground: () => beside().handlers.memory_ground(),
  };
}

/** Each is armed here too: the first full cycle may wait hours for the slot, or be skipped. */
export function startResidentWorkBesideCycles(
  input: AutonomousKnowledgeWorkerInput,
  wiring: {
    signal: AbortSignal;
    held: () => Promise<boolean>;
    cycleRunning: () => boolean;
    setDeadline: (name: ResidentDeadline, at: number | null) => void;
    /** Starts a cycle for what the work left it to do. */
    wake: () => void;
  },
): ResidentWorkBesideCycles {
  const { signal } = wiring;
  const armed = (name: ResidentDeadline) => (at: number | null) => {
    if (!signal.aborted) wiring.setDeadline(name, at);
  };
  const retention = startResidentRetention(input, {
    signal,
    cycleRunning: wiring.cycleRunning,
    arm: armed("retention"),
  });
  const ciReading = startResidentCiReading({
    root: input.storage.paths.repositoryRoot,
    signal,
    held: wiring.held,
    setDeadline: armed("ci_runs"),
    onSettled: wiring.wake,
    onFailure: (error) => input.onFailure(error, "ci_runs"),
  });
  const memoryCanon = startResidentMemoryCanon(input, {
    signal,
    held: wiring.held,
    setDeadline: armed("memory_canon"),
  });
  const decisions = startResidentDecisionComparison(input, {
    signal,
    held: wiring.held,
    setDeadline: armed("decision_comparison"),
  });
  const memoryGround = startResidentMemoryGround(input, {
    signal,
    held: wiring.held,
    setDeadline: armed("memory_ground"),
  });
  void ciReading.arm();
  memoryCanon.arm();
  decisions.arm();
  memoryGround.arm();
  return {
    handlers: {
      retention: () => void retention.run(),
      ci_runs: () => void ciReading.run(),
      memory_canon: () => void memoryCanon.run(),
      decision_comparison: () => void decisions.run(),
      memory_ground: () => void memoryGround.run(),
    },
    afterCycle() {
      if (signal.aborted) return;
      void retention.afterCycle();
      void ciReading.arm();
      memoryCanon.arm();
      decisions.arm();
      memoryGround.arm();
    },
    decisionStoreChanged: () => decisions.hurry(),
    async settled() {
      await retention.settled();
      await ciReading.settled();
      await memoryCanon.settled();
      await decisions.settled();
      await memoryGround.settled();
    },
  };
}

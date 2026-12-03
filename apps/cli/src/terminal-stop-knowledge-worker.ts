// Whether a Stop starts the one-shot knowledge worker. The worker is the bound full CLI and grows
// to about a gigabyte, so it runs only where no host resident serves the checkout: a live resident
// does the same work on its next cycle (ADR-0542).
import { inspectKnowledgeResidentHealth } from "@lervo/repository-knowledge-runtime";

import { launchDetachedKnowledgeWorker } from "./detached-knowledge-worker.js";
import { terminalWorkerEntry } from "./terminal-worker-entry.js";

export type StopKnowledgeWorkerOutcome = "resident_serves" | "no_binding" | "started" | "failed";

/** How the decision reads the checkout; tests give their own. */
export interface StopKnowledgeWorkerPorts {
  residentServes: (root: string) => Promise<boolean>;
  workerEntry: (root: string) => Promise<string | null>;
  launch: typeof launchDetachedKnowledgeWorker;
}

const defaultPorts: StopKnowledgeWorkerPorts = {
  // A resident whose presence cannot be read is taken as absent, so the work still starts.
  residentServes: (root) =>
    inspectKnowledgeResidentHealth(root).then(
      (health) => health.status !== "not_running",
      () => false,
    ),
  workerEntry: (root) => terminalWorkerEntry(root).catch(() => null),
  launch: launchDetachedKnowledgeWorker,
};

export async function startStopKnowledgeWorker(
  input: { root: string; provider: string },
  given: Partial<StopKnowledgeWorkerPorts> = {},
): Promise<StopKnowledgeWorkerOutcome> {
  const ports = { ...defaultPorts, ...given };
  if (await ports.residentServes(input.root)) return "resident_serves";
  // Without a current binding nothing starts; the host resident's next cycle does the same work.
  const entry = await ports.workerEntry(input.root);
  if (entry === null) return "no_binding";
  const started = await ports
    .launch({
      root: input.root,
      entry,
      args: ["knowledge", "worker", "--once", "--provider", input.provider],
    })
    .catch(() => false);
  return started ? "started" : "failed";
}

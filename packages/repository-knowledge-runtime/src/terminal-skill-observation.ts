import { withProcessCostScope } from "@lervo/repository-knowledge";
import { withRepositoryKnowledgeWorkerLock } from "@lervo/repository-knowledge-compiler";

import { detachedRunFailureCode } from "./detached-run-failures.js";
import { runOwnerTurnStep } from "./owner-turn-step-failures.js";
import { withUpgradeSignal } from "./upgrade-preemption.js";
import type { KeptFindings, KnowledgeWorkerCycleInput } from "./worker-cycle-contract.js";

/**
 * The cycle's first step: it reads the skills of the turns that ended. Transcript evidence is
 * host-local observation; it requires no provider call or convergence authority. ADR-0832: a
 * waiting upgrade stops it between turns and the rest stay queued; the answer is whether it ran to
 * its end. Its failure ends no cycle and is kept until it next succeeds (pli_eab4a2b1); a run that
 * found the worker lock held, or that an upgrade stopped, keeps nothing.
 */
export function observeTerminalSkillsUnlessUpgradeWaits(
  input: KnowledgeWorkerCycleInput,
  kept: KeptFindings,
): Promise<boolean> {
  const root = input.storage.paths.repositoryRoot;
  const now = new Date();
  const unkept = (why: string) => {
    kept.terminalSkillsUnkept = why;
  };
  return withProcessCostScope("terminal_skills", () =>
    withUpgradeSignal(input, async (upgrade) => {
      const observe = async () => {
        // Keep resident parsing lazy: hooks import the package's observation-only queue exports.
        const { runTerminalSkillObservationCycle } = await import("./terminal-skill-stage.js");
        await runTerminalSkillObservationCycle({ storage: input.storage, now, signal: upgrade });
        // Stopped before the queue's end, it says nothing of the turns it did not reach.
        upgrade.throwIfAborted();
      };
      await withRepositoryKnowledgeWorkerLock(root, () =>
        runOwnerTurnStep({
          root: () => root,
          step: "terminal_skills",
          now,
          signal: upgrade,
          run: observe,
          unkept,
        }),
      ).catch((error: unknown) => unkept(`${detachedRunFailureCode(error)} (worker lock)`));
      return !upgrade.aborted;
    }),
  );
}

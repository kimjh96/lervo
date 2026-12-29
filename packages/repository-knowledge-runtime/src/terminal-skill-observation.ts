import { withProcessCostScope } from "@lervo/repository-knowledge";
import { withRepositoryKnowledgeWorkerLock } from "@lervo/repository-knowledge-compiler";

import { detachedRunFailureCode } from "./detached-run-failures.js";
import { spentWhileOthersWait } from "./full-cycle-hold-bound.js";
import { runOwnerTurnStep } from "./owner-turn-step-failures.js";
import { withUpgradeSignal } from "./upgrade-preemption.js";
import type { KeptFindings, KnowledgeWorkerCycleInput } from "./worker-cycle-contract.js";

/** ADR-0982: how long a cycle observes terminal skills while another repository waits. */
const TERMINAL_SKILL_SHARE_MILLISECONDS = 5 * 60_000;

/**
 * The cycle's first step: it reads the skills of the turns that ended. Transcript evidence is
 * host-local observation; it requires no provider call or convergence authority. ADR-0832: a
 * waiting upgrade stops it between turns and the rest stay queued; the answer is whether the cycle
 * goes on. ADR-0982: while another repository waits it takes only its share, so a long queue leaves
 * the cycle time for the steps after it. Its failure ends no cycle and is kept until it next
 * succeeds (pli_eab4a2b1); a run that found the worker lock held, or that an upgrade or its share
 * stopped before the queue's end, keeps nothing.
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
      const share = new AbortController();
      const stopped = AbortSignal.any([upgrade, share.signal]);
      const spent =
        input.shouldYield === undefined
          ? async () => false
          : spentWhileOthersWait(TERMINAL_SKILL_SHARE_MILLISECONDS, input.shouldYield, Date.now);
      const observe = async () => {
        // Keep resident parsing lazy: hooks import the package's observation-only queue exports.
        const { runTerminalSkillObservationCycle } = await import("./terminal-skill-stage.js");
        await runTerminalSkillObservationCycle({
          storage: input.storage,
          now,
          signal: stopped,
          shouldStop: async () => {
            if (!(await spent())) return false;
            share.abort();
            return true;
          },
        });
        // Stopped before the queue's end, it says nothing of the turns it did not reach.
        stopped.throwIfAborted();
      };
      await withRepositoryKnowledgeWorkerLock(root, "terminal_skills", () =>
        runOwnerTurnStep({
          root: () => root,
          step: "terminal_skills",
          now,
          // Only its own stop: a failure of the work after the last turn is kept, stopped or not.
          stopped: (error) => stopped.aborted && error === stopped.reason,
          run: observe,
          unkept,
        }),
      ).catch((error: unknown) => unkept(`${detachedRunFailureCode(error)} (worker lock)`));
      return !upgrade.aborted;
    }),
  );
}

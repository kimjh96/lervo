// Event resume's check of one repository (ADR-0696 part 2): its forge waits, one forge poll for
// every anchor a wait there can still change, and the wait function's decision for each, from the
// same inputs the `Stop` gate passes it. A poll that fails answers `failed` with the anchor
// check's reason, and the same waits are not polled again until they change.
import { openKnowledgeStoreStorage, openProjectStorage } from "@lervo/project-storage";
import { AnchorProbeError, anchorKey, createAnchorChecker } from "@lervo/repository-knowledge";
import {
  createAnchorProbes,
  decideCommitmentResumes,
  forgeWaits,
  ghRunner,
  oldestReviewSince,
  pollableWaits,
  pollForge,
  polledAnchors,
  readPlanLedger,
  settledCiWaits,
  waitKey,
} from "@lervo/repository-knowledge-runtime";

import type { ResumeCheck } from "./event-resume.js";
import { defaultForgeObservationHookPorts } from "./forge-observation-hook.js";
import {
  forgeObservationsPath,
  keepForgeHookRecordsAfter,
  recordForgeObservations,
} from "./forge-observations-file.js";
import { commitmentWaitInputs } from "./commitment-wait-inputs.js";

export function defaultResumeCheck(environment: NodeJS.ProcessEnv = process.env) {
  const observations = forgeObservationsPath(environment);
  const repositoryOf = defaultForgeObservationHookPorts(environment).repositoryOf;
  return async (
    root: string,
    settled: ReadonlySet<string>,
    failedPoll: string | null,
  ): Promise<ResumeCheck> => {
    const storage = await openKnowledgeStoreStorage(root);
    const project = await openProjectStorage(root).catch(async (error: unknown) => {
      await storage.close();
      throw error;
    });
    try {
      const waits = await forgeWaits(storage);
      if (waits.status !== "read") return { status: "idle" };
      const now = new Date();
      await keepForgeHookRecordsAfter(observations, oldestReviewSince(waits.waiting), now);
      const inputs = await commitmentWaitInputs({
        project,
        agents: waits.all.map(({ entry }) => entry.agentId),
        now,
        environment,
      });
      const pollable = pollableWaits(waits.waiting, inputs.resumed, settled);
      if (waits.waiting.length === 0) return { status: "idle" };
      if (pollable.length === 0) return { status: "checked", ended: [], settled, polling: false };
      const polled = polledAnchors(pollable);
      const pollKey = JSON.stringify(polled.map(({ anchor }) => anchorKey(anchor)).sort());
      if (pollKey === failedPoll) return { status: "failed", reason: "unchanged", pollKey };
      const repository = await repositoryOf(root);
      if (repository === null) return { status: "failed", reason: "forge_unavailable", pollKey };
      const readLedger = () => readPlanLedger(project);
      const poll = await pollForge({
        gh: ghRunner(root, "gh"),
        repository,
        polled,
        rest: createAnchorProbes({ repositoryRoot: root, readPlanLedger: readLedger }),
      }).catch((error: unknown) => {
        if (error instanceof AnchorProbeError) return error;
        throw error;
      });
      if (poll instanceof AnchorProbeError)
        return { status: "failed", reason: poll.reason, pollKey };
      await recordForgeObservations(observations, poll.observations, now);
      const states = await createAnchorChecker({ probes: poll.probes })(
        polled.map(({ anchor }) => anchor),
      );
      const decision = await decideCommitmentResumes({
        storage,
        waits: { ...waits, waiting: pollable },
        anchorStates: new Map(states.map((state) => [anchorKey(state.anchor), state])),
        ...inputs,
        now,
      });
      const nextSettled = new Set([...settled, ...settledCiWaits(decision)]);
      const ended = new Set(decision.ended.map(({ itemId }) => itemId));
      const remaining = pollableWaits(
        pollable.filter(({ itemId }) => !ended.has(itemId)),
        [],
        nextSettled,
      );
      return {
        status: "checked",
        ended: decision.ended,
        settled: nextSettled,
        polling: remaining.length > 0,
      };
    } finally {
      await project.close();
      await storage.close();
    }
  };
}

/** The keys of the forge waits the store holds now, or null when it cannot be read. */
export async function currentWaitKeys(root: string): Promise<ReadonlySet<string> | null> {
  const storage = await openKnowledgeStoreStorage(root);
  try {
    const waits = await forgeWaits(storage);
    if (waits.status === "off") return new Set();
    if (waits.status === "unreadable") return null;
    return new Set(waits.waiting.map(waitKey));
  } finally {
    await storage.close();
  }
}

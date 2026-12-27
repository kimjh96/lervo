import {
  inspectKnowledgeMaterializationOwner,
  recoverKnowledgeMaterialization,
} from "@lervo/repository-knowledge";
import { openProjectStorage } from "@lervo/project-storage";
import { readRepositoryHold } from "@lervo/repository-registry";

import { noticeEffect } from "./effect-notice.js";
import { materializationEventRecorded } from "./knowledge-materialization-history.js";

/** What the effect notice of a recovery says. */
const RECOVERY_NOTICE = {
  effect: "knowledge_materialization_recovery",
  target: "knowledge_materialization",
  reviewer: "materialization journal",
  reason: "a write that stopped part-way was settled before the hooks were installed",
  undo: "none: the files hold what they held before the write, or all of what it recorded",
} as const;

type Recovered = Awaited<ReturnType<typeof recoverKnowledgeMaterialization>>;

/** What a recovery did, in one phrase. */
export const recoveredText = ({ disposition }: Pick<Recovered, "disposition">): string =>
  disposition === "rolled_back"
    ? "changes before the event were rolled back"
    : "recorded event outputs were retained and markers removed";

/** Settles an interrupted write from its journal and the project's recorded events. */
export async function recoverMaterialization(repositoryRoot: string): Promise<Recovered> {
  const storage = await openProjectStorage(repositoryRoot);
  try {
    return await recoverKnowledgeMaterialization({
      repositoryRoot,
      eventRecorded: (planId) => materializationEventRecorded(storage.events, planId),
    });
  } finally {
    await storage.close();
  }
}

/**
 * Settles a write that a stopped process left half done, for a command someone runs to start a
 * project (ADR-0484). A live write is left to its owner, and a repository the owner holds is left
 * as it is. Two starts may both find the write: the one that comes second has nothing to settle.
 */
export async function settleInterruptedMaterialization(
  repositoryRoot: string,
  now: Date,
): Promise<void> {
  const interrupted = async () =>
    (await inspectKnowledgeMaterializationOwner({ repositoryRoot })) === "interrupted";
  if (!(await interrupted()) || (await readRepositoryHold(repositoryRoot)) !== null) return;
  let recovered: Recovered;
  try {
    recovered = await recoverMaterialization(repositoryRoot);
  } catch (error) {
    if (await interrupted()) throw error;
    return;
  }
  await noticeEffect({
    repositoryRoot,
    effect: RECOVERY_NOTICE.effect,
    subject: recovered.planId,
    targets: [RECOVERY_NOTICE.target],
    reason: `${RECOVERY_NOTICE.reason}: ${recoveredText(recovered)}`,
    reviewers: [RECOVERY_NOTICE.reviewer],
    verdict: recovered.disposition,
    undo: RECOVERY_NOTICE.undo,
    now,
  });
}

import { randomUUID } from "node:crypto";

import type { ProjectStorage } from "@lervo/project-storage";
import {
  type readCurrentWorkstreamState,
  withSettledCurrentWorkstream,
} from "@lervo/repository-knowledge";
import type { WorkstreamSnapshot } from "@lervo/schemas";

import { WorkstreamProblem } from "./workstream-problem.js";
import { verifiedCurrentWorkstream, workstreamOrProblem } from "./workstream-services.js";
import { latestWorkstreamEvent } from "./workstream-snapshot-history.js";

type WorkstreamState = NonNullable<Awaited<ReturnType<typeof readCurrentWorkstreamState>>>;

/**
 * The verified workstream of a checkout whose store may lack its history, as after a Node's
 * history moved in and the checkout's own store was set aside. The file is then the only record of
 * the workstream, so its exact bytes become the first history here, under a change kind that says
 * so, and the workstream is verified as usual. The file is never changed. A read-only store and
 * every other problem answer as `verifiedCurrentWorkstream` does.
 */
export async function recordedCurrentWorkstream(
  storage: ProjectStorage,
  checkoutRoot: string = storage.paths.repositoryRoot,
): Promise<WorkstreamSnapshot | null> {
  try {
    return await verifiedCurrentWorkstream(storage, checkoutRoot);
  } catch (error) {
    if (
      !(error instanceof WorkstreamProblem) ||
      error.code !== "workstream_history_missing" ||
      storage.readOnly
    )
      throw error;
  }
  try {
    await withSettledCurrentWorkstream(checkoutRoot, async (state) => {
      if (state !== null) await recordFirstHistory(storage, state);
    });
  } catch (cause) {
    throw new WorkstreamProblem("workstream_history_not_recorded", { cause });
  }
  // Another write may have held the checkout, or have recorded, undone, or replaced the file.
  return verifiedCurrentWorkstream(storage, checkoutRoot);
}

/** The recorded workstream, or the problem that keeps it from being verified. */
export function inspectRecordedWorkstream(storage: ProjectStorage, checkoutRoot?: string) {
  return workstreamOrProblem(() => recordedCurrentWorkstream(storage, checkoutRoot));
}

async function recordFirstHistory(storage: ProjectStorage, state: WorkstreamState): Promise<void> {
  const { snapshot, content, contentHash } = state;
  const artifact = await storage.artifacts.put(content);
  if (artifact.contentHash !== contentHash)
    throw new Error("The stored workstream snapshot differs from the checkout's file.");
  const identity = randomUUID().replaceAll("-", "");
  const recordedAt = new Date().toISOString();
  storage.events.transact((transaction) => {
    // Checkouts share the store but not the gate, so another one may have recorded meanwhile.
    if (latestWorkstreamEvent(storage, snapshot.workstreamId) !== null) return;
    transaction.append({
      eventId: `evt_${identity}`,
      projectId: storage.manifest.projectId,
      runId: `run_${identity}`,
      sessionId: `ses_${identity}`,
      type: "workstream.snapshot.recorded",
      occurredAt: recordedAt,
      actor: { kind: "system" },
      schemaVersion: 1,
      policyVersion: contentHash,
      payload: {
        workstreamId: snapshot.workstreamId,
        revision: snapshot.revision,
        status: snapshot.status,
        changeKind: "checkout_projection_import",
        snapshotArtifactId: `art_${contentHash.slice("sha256:".length)}`,
        snapshotContentHash: contentHash,
        previousSnapshotContentHash: null,
        sourceArtifactId: null,
        sourceContentHash: null,
        recordedAt,
      },
    });
  });
}

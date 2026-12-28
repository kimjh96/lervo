import { lstat } from "node:fs/promises";
import { resolve } from "node:path";

import type { ProjectStorage } from "@lervo/project-storage";
import {
  clearCurrentWorkstreamProjection,
  readCurrentWorkstreamState,
  RepositoryKnowledgeError,
  restoreCurrentWorkstreamState,
  sha256,
} from "@lervo/repository-knowledge";
import type { WorkstreamSnapshot } from "@lervo/schemas";

import { selectBranchWorkstream } from "./workstream-branch-selection.js";
import { checkoutConversationId } from "./workstream-conversation-scope.js";
import { WorkstreamProblem } from "./workstream-problem.js";
import {
  hasImportedWorkstreamOrigin,
  latestWorkstreamEvent,
  recordedSnapshotPlace,
} from "./workstream-snapshot-history.js";

function artifactUri(contentHash: string): string {
  return `lervo-cas://sha256/${contentHash.slice("sha256:".length)}`;
}

/** The checkout's projection; a file that cannot be read is a problem of the workstream. */
async function readProjection(root: string) {
  try {
    return await readCurrentWorkstreamState(root);
  } catch (error) {
    if (!(error instanceof RepositoryKnowledgeError)) throw error;
    throw new WorkstreamProblem("workstream_projection_invalid", { cause: error });
  }
}

/**
 * Puts the event's snapshot into the checkout and returns it. It returns what it wrote instead of
 * reading the file again: another reader may restore a newer snapshot in between.
 */
async function restoreRecordedWorkstream(
  storage: ProjectStorage,
  event: NonNullable<ReturnType<typeof latestWorkstreamEvent>>,
  checkoutRoot: string = storage.paths.repositoryRoot,
) {
  const payload = event.payload as Record<string, unknown>;
  if (typeof payload.snapshotContentHash !== "string")
    throw new WorkstreamProblem("workstream_event_invalid");
  const uri = artifactUri(payload.snapshotContentHash);
  if (!(await storage.artifacts.has(uri)))
    throw new WorkstreamProblem("workstream_snapshot_missing");
  const content = await storage.artifacts.get(uri);
  const contentHash = payload.snapshotContentHash;
  const snapshot = await restoreCurrentWorkstreamState({
    repositoryRoot: checkoutRoot,
    content,
    expectedHash: contentHash,
  });
  return { snapshot, content: Buffer.from(content).toString("utf8"), contentHash };
}

/**
 * Verifies the workstream the checked-out branch continues. Switching branches re-projects that
 * branch's workstream from its recorded history; a branch that continues none selects nothing. A
 * conversation worktree continues its conversation's workstream on every branch it checks out.
 *
 * `checkoutRoot` is the checkout whose branch counts and which keeps the current projection; it
 * defaults to the store's own repository. A linked worktree passes its own root while its events
 * and branch bindings stay in the registered repository's store, so it never reads or clears the
 * main checkout's projection.
 *
 * Throws a `WorkstreamProblem` when the workstream itself cannot be verified.
 */
export async function verifiedCurrentWorkstream(
  storage: ProjectStorage,
  checkoutRoot: string = storage.paths.repositoryRoot,
): Promise<WorkstreamSnapshot | null> {
  const root = checkoutRoot;
  let state = await readProjection(root);
  const selection = await selectBranchWorkstream({
    root,
    bindingsRoot: storage.paths.repositoryRoot,
    conversationId: await checkoutConversationId(storage.paths.repositoryRoot, root),
    projected: state?.snapshot ?? null,
  });
  if (selection.kind === "unbound") {
    if (state !== null) await clearCurrentWorkstreamProjection(root);
    return null;
  }
  if (selection.kind === "bound" && state?.snapshot.workstreamId !== selection.workstreamId) {
    const bound = latestWorkstreamEvent(storage, selection.workstreamId);
    if (bound === null) {
      // The binding outlived its local history, as in a fresh clone before replication.
      if (state !== null) await clearCurrentWorkstreamProjection(root);
      return null;
    }
    state = await restoreRecordedWorkstream(storage, bound, root);
  }
  const event = latestWorkstreamEvent(storage, state?.snapshot.workstreamId);
  if (state === null) {
    if (event === null) return null;
    state = await restoreRecordedWorkstream(storage, event, root);
  }
  if (event === null) {
    // A linked worktree that records into its own store, because this process does not see its
    // repository as registered, finds the projection `lervo workspace start` left but none of the
    // events it recorded into the registered repository.
    if (root === storage.paths.repositoryRoot && (await isLinkedWorktree(root)))
      throw new WorkstreamProblem("workstream_history_elsewhere");
    throw new WorkstreamProblem("workstream_history_missing");
  }
  const payload = event.payload as Record<string, unknown>;
  // Checkouts share one history but each keeps its own projection, so another checkout's update
  // leaves this one behind. Only a snapshot the newest one descends from moves forward: any other
  // may hold what no event recorded.
  if (payload.snapshotContentHash !== state.contentHash) {
    const place = recordedSnapshotPlace(storage, {
      workstreamId: state.snapshot.workstreamId,
      revision: state.snapshot.revision,
      contentHash: state.contentHash,
    });
    if (place !== "continued") throw new WorkstreamProblem(`workstream_projection_${place}`);
    state = await restoreRecordedWorkstream(storage, event, root);
  }
  if (
    payload.workstreamId !== state.snapshot.workstreamId ||
    payload.revision !== state.snapshot.revision ||
    payload.status !== state.snapshot.status ||
    payload.snapshotContentHash !== state.contentHash ||
    payload.snapshotArtifactId !== `art_${state.contentHash.slice("sha256:".length)}`
  ) {
    throw new WorkstreamProblem("workstream_event_invalid");
  }
  const uri = artifactUri(state.contentHash);
  if (!(await storage.artifacts.has(uri)))
    throw new WorkstreamProblem("workstream_snapshot_missing");
  const artifact = await storage.artifacts.get(uri);
  if (
    sha256(artifact) !== state.contentHash ||
    !Buffer.from(artifact).equals(Buffer.from(state.content))
  ) {
    throw new WorkstreamProblem("workstream_snapshot_invalid");
  }
  if (state.snapshot.origin.sourceContentHash !== null) {
    if (
      state.snapshot.origin.sourceArtifactId !==
      `art_${state.snapshot.origin.sourceContentHash.slice("sha256:".length)}`
    ) {
      throw new WorkstreamProblem("workstream_origin_invalid");
    }
    const sourceUri = artifactUri(state.snapshot.origin.sourceContentHash);
    const sourceExists = await storage.artifacts.has(sourceUri);
    if (!sourceExists && !hasImportedWorkstreamOrigin(storage, state.snapshot.workstreamId)) {
      throw new WorkstreamProblem("workstream_origin_missing");
    }
    if (
      sourceExists &&
      sha256(await storage.artifacts.get(sourceUri)) !== state.snapshot.origin.sourceContentHash
    ) {
      throw new WorkstreamProblem("workstream_origin_missing");
    }
  }
  return state.snapshot;
}

/** What `verifiedCurrentWorkstream` answers, for a reader that only reports the problem. */
export function inspectCurrentWorkstream(storage: ProjectStorage, checkoutRoot?: string) {
  return workstreamOrProblem(() => verifiedCurrentWorkstream(storage, checkoutRoot));
}

/**
 * The verified workstream, or the problem that keeps it from being one. A turn's context and its
 * record hold more than the workstream, so they name the problem and keep the rest. Any other
 * failure, such as an unreadable store, still throws.
 */
export async function workstreamOrProblem(
  read: () => Promise<WorkstreamSnapshot | null>,
): Promise<{ snapshot: WorkstreamSnapshot | null; problem: WorkstreamProblem | null }> {
  try {
    return { snapshot: await read(), problem: null };
  } catch (error) {
    if (!(error instanceof WorkstreamProblem)) throw error;
    return { snapshot: null, problem: error };
  }
}

/** A linked worktree keeps `.git` as a file naming its directory in the main repository. */
async function isLinkedWorktree(root: string): Promise<boolean> {
  return (await lstat(resolve(root, ".git")).catch(() => null))?.isFile() === true;
}

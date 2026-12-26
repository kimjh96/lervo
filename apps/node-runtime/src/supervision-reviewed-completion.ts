import type { readCurrentWorkstreamState } from "@lervo/repository-knowledge";

type WorkstreamState = Awaited<ReturnType<typeof readCurrentWorkstreamState>>;

/** A completion that was reviewed but whose event is not recorded yet. */
export interface PendingCompletion {
  original: NonNullable<WorkstreamState>;
  desiredSnapshotHash: string;
}

/** The snapshot on disk must be exactly the completion that was reviewed, one revision later. */
export function assertReviewedCompletion(
  installed: WorkstreamState,
  pending: PendingCompletion,
): void {
  if (
    installed?.contentHash !== pending.desiredSnapshotHash ||
    installed.snapshot.workstreamId !== pending.original.snapshot.workstreamId ||
    installed.snapshot.revision !== pending.original.snapshot.revision + 1 ||
    installed.snapshot.status !== "completed"
  )
    throw new Error("The pending completion bytes differ from their reviewed transition.");
}

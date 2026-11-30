// What the holder's own worktree shows for the paths its recorded changes hold (Lervo ADE
// coordination, "When they hold"). A record is what the holder's last reconciliation found, and
// it can be stale: the holder committed since, or the same patch landed on the integration target
// under another commit. So before a claim is judged, the caller looks at each holder's worktree
// for the entries the claim meets, and the judgment under the lock applies what it saw. A path
// holds only while that worktree has an uncommitted change on it that the target does not have.
import { PathScopeIndex } from "./path-scope-index.js";

/** What Lervo saw in a holder's worktree for one held entry. */
export interface HeldChange {
  /** The holder generation's worktree. */
  readonly worktree: string;
  /** A repository-relative file at or below the entry with an uncommitted change. */
  readonly file: string;
  readonly change: "modified" | "added" | "deleted" | "untracked";
}

/** One record a claim meets: the holder's worktree to look at, and the entries to look for. */
export interface HeldChangeCandidate {
  /** The holder generation's workspace record ID. */
  readonly workspaceId: string;
  /** The record's `recordedAt`, so a look applies only to the record it checked. */
  readonly recordedAt: string;
  readonly worktree: string;
  /** The digest of the holder's integration target ref, `refs/heads/<branch>`. */
  readonly integrationTargetDigest: string;
  /** The record's held entries that overlap the claimed paths. */
  readonly paths: readonly string[];
}

/** What one look at a holder's worktree found for a candidate's entries. */
export interface HeldChangeReview {
  readonly workspaceId: string;
  readonly recordedAt: string;
  /**
   * The entries the worktree no longer changes: nothing uncommitted under them, or only bytes the
   * integration target already has. They hold nothing.
   */
  readonly released: readonly string[];
  /** The entries that still hold, each with the change Lervo saw. */
  readonly seen: readonly { readonly path: string; readonly change: HeldChange }[];
}

/** A record's held entries that overlap `claimed`, or none. */
export function overlappingEntries(
  held: readonly string[],
  claimed: PathScopeIndex<true>,
): string[] {
  return held.filter((path) => claimed.overlaps(path));
}

/** The held entries of a record after the review of its own version, with what each shows. */
export function reviewedEntries(
  held: readonly string[],
  record: { readonly workspaceId: string; readonly recordedAt: string },
  reviews: readonly HeldChangeReview[] | undefined,
): { readonly path: string; readonly seen?: HeldChange }[] {
  const review = reviews?.find(
    (item) => item.workspaceId === record.workspaceId && item.recordedAt === record.recordedAt,
  );
  if (review === undefined) return held.map((path) => ({ path }));
  const released = new Set(review.released);
  const seen = new Map(review.seen.map((item) => [item.path, item.change]));
  return held
    .filter((path) => !released.has(path))
    .map((path) => {
      const change = seen.get(path);
      return change === undefined ? { path } : { path, seen: change };
    });
}

/** Whether `value` is a list of reviews a caller may pass, checked shallowly. */
export function validHeldChangeReviews(value: unknown): boolean {
  return (
    value === undefined ||
    (Array.isArray(value) &&
      value.every(
        (review: Partial<HeldChangeReview> | null) =>
          typeof review?.workspaceId === "string" &&
          typeof review.recordedAt === "string" &&
          Array.isArray(review.released) &&
          Array.isArray(review.seen),
      ))
  );
}

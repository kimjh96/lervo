// Which push a deferred branch claim ran (Lervo ADE coordination, "When a branch claim cannot
// decide"): the earliest `update by push` entry of the remote-tracking branch's reflog after the
// claim, accepted only when it wrote the commit the claim recorded from the tip it recorded. Every
// worktree shares that reflog, so any other entry may be another worktree's push.
import { runGit } from "./workspace-base-git.js";

/** How far before the claim a reflog entry may be dated: the reflog keeps whole seconds. */
const PUSH_TIME_MARGIN_MS = 1000;
/** The most reflog entries the check reads; past them, an entry's old value is unknown. */
const TRACKING_REFLOG_ENTRIES = 200;

/**
 * The push the claim ran, as its old and new values; `unmatched` when the earliest push after the
 * claim is not it, or none came, so the claim stays unchecked.
 */
export type LandedPush =
  | { readonly kind: "landed"; readonly before: string | null; readonly after: string }
  | { readonly kind: "unmatched" };

interface ReflogEntry {
  readonly commit: string;
  readonly subject: string;
  readonly at: number;
}

/** The remote-tracking branch's reflog, oldest first, and whether it holds every entry. */
async function trackingReflog(
  directory: string,
  ref: string,
): Promise<{ readonly entries: ReflogEntry[]; readonly complete: boolean }> {
  const output = await runGit(directory, [
    "log",
    "--walk-reflogs",
    "--date=unix",
    "--format=%H%x00%gs%x00%gd",
    `-n${TRACKING_REFLOG_ENTRIES}`,
    ref,
  ]);
  const entries = output
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [commit = "", subject = "", selector = ""] = line.split("\0");
      const seconds = Number(/@\{(\d+)\}$/u.exec(selector)?.[1] ?? Number.NaN);
      return { commit, subject, at: seconds * 1000 };
    })
    .reverse();
  return { entries, complete: entries.length < TRACKING_REFLOG_ENTRIES };
}

/**
 * The push of `sourceCommit` to `refs/remotes/<remote>/<branch>` that a claim recorded at
 * `createdAt`, from the earliest `update by push` entry since then: accepted only when its new
 * value is `sourceCommit` and its old value is `trackingBefore`, when the claim recorded one. A
 * Git failure throws; the caller keeps the claim unchecked.
 */
export async function landedPush(input: {
  readonly directory: string;
  readonly remote: string;
  readonly branch: string;
  readonly createdAt: string;
  readonly sourceCommit: string;
  /** The tip before the call, null when the branch did not exist, undefined when not recorded. */
  readonly trackingBefore: string | null | undefined;
}): Promise<LandedPush> {
  const { entries, complete } = await trackingReflog(
    input.directory,
    `refs/remotes/${input.remote}/${input.branch}`,
  );
  const claimedAt = Date.parse(input.createdAt);
  const since = claimedAt - PUSH_TIME_MARGIN_MS;
  // The claim saw the recorded tip, so it came after the latest entry that wrote that tip by then;
  // the margin alone would let in earlier pushes of the same second. A branch that did not exist
  // has a reflog from its creation on, all of it after the claim.
  let from = 0;
  if (input.trackingBefore !== null && input.trackingBefore !== undefined) {
    const wrote = entries.findLastIndex(
      (entry) => entry.commit === input.trackingBefore && entry.at <= claimedAt,
    );
    if (wrote === -1) return { kind: "unmatched" };
    from = wrote + 1;
  }
  const offset = entries
    .slice(from)
    .findIndex((entry) => entry.subject.startsWith("update by push") && entry.at >= since);
  if (offset === -1) return { kind: "unmatched" };
  const at = from + offset;
  const pushed = entries[at]!;
  // The oldest entry read replaced a value the reflog no longer shows unless it holds every entry.
  if (at === 0 && !complete) return { kind: "unmatched" };
  const before = at === 0 ? null : entries[at - 1]!.commit;
  if (pushed.commit !== input.sourceCommit) return { kind: "unmatched" };
  if (input.trackingBefore !== undefined && before !== input.trackingBefore)
    return { kind: "unmatched" };
  return { kind: "landed", before, after: pushed.commit };
}

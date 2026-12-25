import { firstHead } from "./document-freshness-first-head.js";
import { existingCommits, residentGit } from "./document-freshness-resident-git.js";

/**
 * The last HEAD up to which no range of the resident was left unchecked in this view (ADR-0932).
 * Git keeps a `refs/worktree/` ref for one worktree only and removes it with that worktree, so no
 * copied state can stand in for it. Git's clean-up run from another worktree does not keep the
 * commit it names, but every check that leaves nothing behind moves it to the HEAD in use.
 */
const COVERED_HEAD_REF = "refs/worktree/lervo/freshness-covered-head";

export async function recordCoveredHead(viewRoot: string, head: string): Promise<void> {
  await residentGit(viewRoot, ["update-ref", COVERED_HEAD_REF, head]);
}

/** The recorded commit, or null when this view has none, as one an older version made. */
async function recordedCoveredHead(viewRoot: string): Promise<string | null> {
  return residentGit(viewRoot, ["rev-parse", "--verify", "--quiet", COVERED_HEAD_REF]).then(
    (name) => name.trim() || null,
    () => null,
  );
}

/**
 * The commit at or before the start of every range the resident of `viewRoot` lost, or null when
 * none is known or Git no longer holds it. A view made before Lervo recorded one is read from the
 * log of its HEAD: every start was HEAD of this view when the resident wrote it, so the first
 * commit of a whole log is at or before them all, unless the log began after `observedAt`, the
 * times the resident's state holds.
 */
export async function headBeforeEveryRange(
  viewRoot: string,
  observedAt: readonly string[],
): Promise<string | null> {
  const before = (await recordedCoveredHead(viewRoot)) ?? (await firstOf(viewRoot, observedAt));
  if (before === null) return null;
  return (await existingCommits(viewRoot, [before])).has(before) ? before : null;
}

async function firstOf(viewRoot: string, observedAt: readonly string[]): Promise<string | null> {
  const first = await firstHead(viewRoot);
  if (first === null || observedAt.some((at) => Date.parse(at) < first.at.getTime())) return null;
  return first.revision;
}

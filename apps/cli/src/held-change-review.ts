// A look at a holder's worktree before a claim is judged (Lervo ADE coordination, "When they
// hold"): which of the entries its recorded changes hold still have an uncommitted change there
// that the integration target does not already have. The judgment applies it under the lock, so
// a stale record, or a patch that landed on the target under another commit, no longer blocks.
import { realpath } from "node:fs/promises";

import {
  readHeldChangeCandidates,
  type HeldChange,
  type HeldChangeCandidate,
  type HeldChangeReview,
} from "@lervo/agent-workforce";
import { repositoryCoordinateDigest } from "@lervo/project-storage";

import { fields, git } from "./checkout-git.js";

/** The most changed files one look compares with the target; past it, every entry holds. */
const MAXIMUM_COMPARED_FILES = 256;
/** How much of the time left before the lock the looks may spend, so the claim still fits. */
const REVIEW_SHARE = 0.5;
const OBJECT = /^[a-f0-9]{40,64}$/u;

interface ChangedFile {
  readonly file: string;
  readonly change: HeldChange["change"];
}

/** `git status --porcelain=v1 -z --no-renames` records as changed files. */
function changedFiles(output: string): ChangedFile[] {
  return fields(output).flatMap((record): ChangedFile[] => {
    const status = record.slice(0, 2);
    const file = record.slice(3);
    if (file === "") return [];
    const change =
      status === "??"
        ? "untracked"
        : status.includes("D")
          ? "deleted"
          : status[0] === "A"
            ? "added"
            : "modified";
    return [{ file, change }];
  });
}

/** The commit the holder's integration target names, or null when no local branch is it. */
async function targetTip(
  candidate: HeldChangeCandidate,
  remaining: () => number,
): Promise<string | null> {
  const listed = await git(
    candidate.worktree,
    ["for-each-ref", "--format=%(refname)%00%(objectname)", "refs/heads"],
    remaining,
  );
  for (const line of (listed ?? "").split("\n")) {
    const [ref, object] = line.split("\0");
    if (ref !== undefined && repositoryCoordinateDigest(ref) === candidate.integrationTargetDigest)
      return object !== undefined && OBJECT.test(object) ? object : null;
  }
  return null;
}

/**
 * The changed files whose worktree bytes the target already has: the same blob, or a deletion of
 * a file the target does not have. Null when Git could not tell, so nothing counts as landed.
 */
async function landedFiles(
  candidate: HeldChangeCandidate,
  files: readonly ChangedFile[],
  remaining: () => number,
): Promise<Set<string> | null> {
  const tip = await targetTip(candidate, remaining);
  if (tip === null) return null;
  const tree = await git(
    candidate.worktree,
    ["ls-tree", "-z", tip, "--", ...files.map((item) => item.file)],
    remaining,
  );
  if (tree === null) return null;
  const onTarget = new Map<string, string>();
  for (const entry of fields(tree)) {
    // A file name may hold a tab; only the first one ends the mode, type, and object.
    const tab = entry.indexOf("\t");
    if (tab < 0) continue;
    const [, type, object] = entry.slice(0, tab).split(" ");
    if (type === "blob" && object !== undefined) onTarget.set(entry.slice(tab + 1), object);
  }
  const present = files.filter((item) => item.change !== "deleted");
  const hashed =
    present.length === 0
      ? ""
      : await git(
          candidate.worktree,
          ["hash-object", "--", ...present.map((item) => item.file)],
          remaining,
        );
  if (hashed === null) return null;
  const objects = hashed.split("\n").filter((line) => line !== "");
  if (objects.length !== present.length) return null;
  const landed = new Set<string>();
  for (const item of files)
    if (item.change === "deleted" && !onTarget.has(item.file)) landed.add(item.file);
  present.forEach((item, index) => {
    if (onTarget.get(item.file) === objects[index]) landed.add(item.file);
  });
  return landed;
}

/**
 * Whether Git answers for the holder's worktree itself. A worktree whose `.git` is gone inside
 * another repository would answer for that one, and release every entry it does not change.
 */
async function ownCheckout(
  candidate: HeldChangeCandidate,
  remaining: () => number,
): Promise<boolean> {
  const top = (await git(candidate.worktree, ["rev-parse", "--show-toplevel"], remaining))?.trim();
  if (top === undefined || top === "") return false;
  const [own, answered] = await Promise.all([
    realpath(candidate.worktree).catch(() => null),
    realpath(top).catch(() => null),
  ]);
  return own !== null && own === answered;
}

const under = (file: string, entry: string) => file === entry || file.startsWith(`${entry}/`);

/**
 * One look at a holder's worktree for a candidate's entries, or null when Git could not answer in
 * time, so the record holds as it stands.
 */
export async function reviewHeldChange(
  candidate: HeldChangeCandidate,
  remaining: () => number,
): Promise<HeldChangeReview | null> {
  if (!(await ownCheckout(candidate, remaining))) return null;
  const status = await git(
    candidate.worktree,
    [
      "status",
      "--porcelain=v1",
      "-z",
      "--untracked-files=all",
      "--no-renames",
      "--",
      ...candidate.paths,
    ],
    remaining,
  );
  if (status === null) return null;
  const files = changedFiles(status);
  const landed =
    files.length === 0 || files.length > MAXIMUM_COMPARED_FILES
      ? new Set<string>()
      : await landedFiles(candidate, files, remaining);
  const released: string[] = [];
  const seen: { path: string; change: HeldChange }[] = [];
  for (const path of candidate.paths) {
    const holding = files.find(
      (item) => under(item.file, path) && !(landed?.has(item.file) ?? false),
    );
    if (holding === undefined) released.push(path);
    else seen.push({ path, change: { worktree: candidate.worktree, ...holding } });
  }
  return {
    workspaceId: candidate.workspaceId,
    recordedAt: candidate.recordedAt,
    released,
    seen,
  };
}

/**
 * What other conversations' worktrees show for the recorded entries `paths` overlap, looked at
 * before the scheduler lock within half the time left before `deadline`, on the `performance.now()`
 * clock. It never throws: a holder Lervo could not look at holds as recorded.
 */
export async function reviewHeldChanges(input: {
  readonly repositoryRoot: string;
  readonly claimantConversationId: string;
  readonly claimantAgentId: string;
  readonly paths: readonly string[];
  readonly deadline: number;
  readonly now: Date;
}): Promise<HeldChangeReview[]> {
  const budget = (input.deadline - performance.now()) * REVIEW_SHARE;
  const until = performance.now() + budget;
  const remaining = () => Math.floor(until - performance.now());
  if (input.paths.length === 0 || remaining() <= 0) return [];
  const candidates = await readHeldChangeCandidates({
    repositoryRoot: input.repositoryRoot,
    claimantConversationId: input.claimantConversationId,
    claimantAgentId: input.claimantAgentId,
    paths: input.paths,
    now: input.now,
  }).catch(() => []);
  const reviews = await Promise.all(
    candidates.map((candidate) => reviewHeldChange(candidate, remaining).catch(() => null)),
  );
  return reviews.filter((review): review is HeldChangeReview => review !== null);
}

import { promisify } from "node:util";

import { execFile } from "@lervo/bounded-process";
import {
  MAXIMUM_WORKSTREAM_BRANCH_BINDINGS,
  RepositoryKnowledgeError,
  type WorkstreamBranchBindings,
} from "@lervo/repository-knowledge";

const execute = promisify(execFile);

/** Adding a branch binding: the bindings to write, or why they cannot take it. */
export type BranchBindingOutcome =
  | { kind: "bound"; bindings: WorkstreamBranchBindings }
  /** Every bound branch is still in use, so no binding can make room. */
  | { kind: "full" }
  /** Git could not list the branches, so it is unknown which bindings could make room. */
  | { kind: "unlisted" };

async function git(root: string, ...arguments_: string[]): Promise<string> {
  const { stdout } = await execute("git", ["-C", root, ...arguments_], {
    timeout: 5_000,
    maxBuffer: MAXIMUM_WORKSTREAM_BRANCH_BINDINGS * 4096,
  });
  return stdout;
}

/** The local branches among `refs` Git lists, one ref per line. */
const branchNames = (stdout: string) =>
  stdout
    .split("\n")
    .filter((ref) => ref.startsWith("refs/heads/"))
    .map((ref) => ref.slice("refs/heads/".length));

/** The repository's local branch names, or null when Git cannot list them. */
export async function localBranches(root: string): Promise<Set<string> | null> {
  return git(root, "for-each-ref", "--format=%(refname)", "refs/heads").then(
    (stdout) => new Set(branchNames(stdout)),
    () => null,
  );
}

/** The local branches every commit of which `target` already holds. */
async function mergedInto(root: string, target: string): Promise<string[]> {
  return branchNames(
    await git(root, "for-each-ref", "--format=%(refname)", `--merged=${target}`, "refs/heads"),
  );
}

/**
 * The local branches whose bindings may still select a workstream, or null when Git cannot list
 * them: every branch, except one the default branch or its upstream already holds that no worktree
 * has checked out. Such a branch's work has landed, and no checkout selects by it.
 */
export async function branchesInUse(
  root: string,
  defaultBranch: string,
): Promise<Set<string> | null> {
  try {
    const all = await localBranches(root);
    if (all === null) return null;
    const upstream = await git(root, "rev-parse", "--abbrev-ref", `${defaultBranch}@{upstream}`)
      .then((stdout) => stdout.trim())
      .catch(() => "");
    const merged = new Set([
      ...(await mergedInto(root, `refs/heads/${defaultBranch}`)),
      ...(upstream === "" ? [] : await mergedInto(root, upstream)),
    ]);
    const worktrees = await git(root, "worktree", "list", "--porcelain");
    const checkedOut = new Set(
      worktrees
        .split("\n")
        .filter((line) => line.startsWith("branch refs/heads/"))
        .map((line) => line.slice("branch refs/heads/".length)),
    );
    return new Set(
      [...all].filter(
        (branch) => branch === defaultBranch || checkedOut.has(branch) || !merged.has(branch),
      ),
    );
  } catch {
    return null;
  }
}

/**
 * The bindings with `branch` bound to the workstream, kept within their bound: past it, the
 * bindings of branches `listBranches` no longer names go first, never the default branch's: those
 * Git no longer has, and merged ones no worktree has checked out (`branchesInUse`). It runs only
 * then.
 */
export async function withBranchBinding(
  listBranches: () => Promise<Set<string> | null>,
  bindings: WorkstreamBranchBindings,
  branch: string,
  workstreamId: string,
): Promise<BranchBindingOutcome> {
  const next = { ...bindings, bindings: { ...bindings.bindings, [branch]: workstreamId } };
  if (Object.keys(next.bindings).length <= MAXIMUM_WORKSTREAM_BRANCH_BINDINGS)
    return { kind: "bound", bindings: next };
  const existing = await listBranches();
  if (existing === null) return { kind: "unlisted" };
  const kept = Object.entries(next.bindings).filter(
    ([name]) => name === branch || name === bindings.defaultBranch || existing.has(name),
  );
  return kept.length <= MAXIMUM_WORKSTREAM_BRANCH_BINDINGS
    ? { kind: "bound", bindings: { ...bindings, bindings: Object.fromEntries(kept) } }
    : { kind: "full" };
}

/** Why a branch could not be bound, and what to do; only a full file asks to delete branches. */
export function branchBindingRefusal(
  outcome: Exclude<BranchBindingOutcome, { kind: "bound" }>,
): RepositoryKnowledgeError {
  return new RepositoryKnowledgeError(
    "knowledge_reconciliation_conflict",
    outcome.kind === "full"
      ? "The workstream branch bindings are full: every bound branch is unmerged or checked out in a worktree. Delete local branches you no longer need, then retry."
      : "The workstream branch bindings are full, and Git could not list the branches to find bindings it no longer needs. Retry the command.",
  );
}

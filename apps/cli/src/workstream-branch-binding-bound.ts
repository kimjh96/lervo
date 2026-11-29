import { execFile } from "node:child_process";
import { promisify } from "node:util";

import {
  MAXIMUM_WORKSTREAM_BRANCH_BINDINGS,
  RepositoryKnowledgeError,
  type WorkstreamBranchBindings,
} from "@lervo/repository-knowledge";

const execute = promisify(execFile);

/** Adding a branch binding: the bindings to write, or why they cannot take it. */
export type BranchBindingOutcome =
  | { kind: "bound"; bindings: WorkstreamBranchBindings }
  /** Every bound branch still exists, so no binding can make room. */
  | { kind: "full" }
  /** Git could not list the branches, so it is unknown which bindings could make room. */
  | { kind: "unlisted" };

/** The repository's local branch names, or null when Git cannot list them. */
export async function localBranches(root: string): Promise<Set<string> | null> {
  try {
    const { stdout } = await execute(
      "git",
      ["-C", root, "for-each-ref", "--format=%(refname)", "refs/heads"],
      { timeout: 5_000, maxBuffer: MAXIMUM_WORKSTREAM_BRANCH_BINDINGS * 1024 },
    );
    return new Set(
      stdout
        .split("\n")
        .filter((ref) => ref.startsWith("refs/heads/"))
        .map((ref) => ref.slice("refs/heads/".length)),
    );
  } catch {
    return null;
  }
}

/**
 * The bindings with `branch` bound to the workstream, kept within their bound: past it, the
 * bindings of branches Git no longer has go first, never the default branch's. `listBranches`
 * runs only then.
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
      ? "The workstream branch bindings are full: every bound branch still exists. Delete merged local branches, then retry."
      : "The workstream branch bindings are full, and Git could not list the branches to find bindings it no longer needs. Retry the command.",
  );
}

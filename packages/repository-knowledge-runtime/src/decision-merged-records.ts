// ADR-0930: which decision records of the checkout's `HEAD` its default branch holds. The resident
// reads the main checkout, and an agent may work on a branch there, so `HEAD` alone does not say
// that a decision was merged.
import { execFile } from "@lervo/bounded-process";
import { promisify } from "node:util";

import { repositoryBaseBranch } from "./checkout-base-branch.js";
import { documentProposalBaseRef } from "./knowledge-proposal-lifecycle.js";

const execute = promisify(execFile);
const GIT_TIMEOUT_MS = 20_000;
const MAXIMUM_OUTPUT_BYTES = 16 * 1024 * 1024;

/**
 * - `merged`: the default branch holds the record as `HEAD` does.
 * - `changed`: it holds the record with other bytes, so what `HEAD` says is not merged.
 * - `added`: it does not hold the record at all.
 */
export type DecisionRecordMergeState = "merged" | "changed" | "added";

/**
 * The branch a decision counts as merged on. It is the remote's copy whenever there is one: a
 * commit on a local default branch has not been pushed, and the push is where its author is told.
 * A repository without a remote and without a branch of a usual name has only its own history.
 */
async function defaultBranchRef(root: string): Promise<string> {
  const base = await repositoryBaseBranch(root);
  if (base === null) return documentProposalBaseRef(root);
  const tracked = `refs/remotes/origin/${base}`;
  const { stdout } = await execute("git", ["for-each-ref", "--format=%(refname)", tracked], {
    cwd: root,
    timeout: GIT_TIMEOUT_MS,
  });
  return stdout.trim() === tracked ? tracked : `refs/heads/${base}`;
}

/**
 * Compares the default branch with `revision`, reading only the paths that differ. A Git that
 * cannot answer throws, so the step fails with that reason instead of taking a draft for merged.
 */
export async function decisionMergeStates(
  root: string,
  revision: string,
): Promise<(path: string) => DecisionRecordMergeState> {
  const base = await defaultBranchRef(root);
  const { stdout } = await execute(
    "git",
    ["diff", "--name-status", "--no-renames", "-z", base, revision, "--"],
    { cwd: root, timeout: GIT_TIMEOUT_MS, maxBuffer: MAXIMUM_OUTPUT_BYTES },
  );
  const states = new Map<string, DecisionRecordMergeState>();
  const fields = stdout.split("\0");
  for (let index = 0; index + 1 < fields.length; index += 2)
    states.set(fields[index + 1]!, fields[index] === "A" ? "added" : "changed");
  return (path) => states.get(path) ?? "merged";
}

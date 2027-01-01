// The base branch as agent memory upkeep reads it (ADR-0693 decision 5, ADR-0726 decision 4):
// reverts and deleted paths put entries to rest only on what the base branch holds.
import { execFile } from "@lervo/bounded-process";

import { baseBranchRef, repositoryBaseBranch } from "./checkout-base-branch.js";
import { GitReadError } from "./git-read-error.js";
import { MAXIMUM_PER_ITEM_RECORD_BYTES } from "./instruction-capture-private-file.js";

export const AGENT_MEMORY_STATE_ROOT = ".lervo/state/knowledge/agent-memory";
/**
 * The bound for a record there that keeps something for every entry. Such a record grows with the
 * entries, so the default bound of a private record is too small for it: at 3,208 entries
 * `unused.json` held 422 KB and read as absent (ADR-0951).
 */
export const AGENT_MEMORY_STATE_BYTES = MAXIMUM_PER_ITEM_RECORD_BYTES;

export interface GitAnswer {
  ok: boolean;
  out: string;
  /** What the process failed with; null when it answered. */
  failure: Error | null;
}

export function git(
  root: string,
  args: string[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<GitAnswer> {
  return new Promise((resolveRun) => {
    execFile(
      "git",
      args,
      { cwd: root, env, timeout: 20_000, maxBuffer: 16 * 1024 * 1024 },
      (error, out) => resolveRun({ ok: error === null, out: String(out), failure: error }),
    );
  });
}

/** Git's output, or a failure named `code` that says why there is none. */
export async function gitOutput(root: string, args: string[], code: string): Promise<string> {
  const { out, failure } = await git(root, args);
  if (failure !== null) throw new GitReadError(code, `git ${args[0]}`, failure);
  return out;
}

/**
 * Where the work of this repository lands, read as every other step reads it: the default branch's
 * copy on `origin`, unless the local branch holds commits that copy lacks. Null when neither
 * exists. A repository whose owner lands without pushing is otherwise judged by an old commit.
 */
export async function baseRef(root: string): Promise<string | null> {
  const branch = await repositoryBaseBranch(root);
  return branch === null ? null : ((await baseBranchRef(root, branch))?.ref ?? null);
}

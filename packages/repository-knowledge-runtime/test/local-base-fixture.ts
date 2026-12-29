// A checkout whose base branch follows a remote that a second clone advances, on real Git.
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { KNOWLEDGE_OUTPUT_COMMIT_IDENTITY } from "../src/knowledge-output-commit.js";

const roots: string[] = [];

export async function removeLocalBaseRepositories(): Promise<void> {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
}

const OWNER = {
  GIT_AUTHOR_NAME: "Owner",
  GIT_AUTHOR_EMAIL: "owner@example.invalid",
  GIT_COMMITTER_NAME: "Owner",
  GIT_COMMITTER_EMAIL: "owner@example.invalid",
};

export function git(cwd: string, args: string[], env: Record<string, string> = OWNER): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, ...env, GIT_CONFIG_NOSYSTEM: "1" },
  }).trim();
}

export async function commit(
  cwd: string,
  path: string,
  content: string,
  env: Record<string, string> = OWNER,
): Promise<string> {
  await writeFile(join(cwd, path), content);
  git(cwd, ["add", path], env);
  git(cwd, ["commit", "--quiet", "--no-verify", "-m", `change ${path}`], env);
  return git(cwd, ["rev-parse", "HEAD"]);
}

export const lervo = KNOWLEDGE_OUTPUT_COMMIT_IDENTITY as unknown as Record<string, string>;

/** A bare remote, the owner's checkout, and a second clone that advances the remote. */
export async function repositories() {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-local-base-"));
  roots.push(root);
  const remote = join(root, "remote.git");
  const checkout = join(root, "checkout");
  const other = join(root, "other");
  git(root, ["init", "--quiet", "--bare", "--initial-branch=main", remote]);
  git(root, ["clone", "--quiet", remote, checkout]);
  git(checkout, ["checkout", "--quiet", "-b", "main"]);
  await commit(checkout, "a.md", "a\n");
  git(checkout, ["push", "--quiet", "origin", "main"]);
  git(checkout, ["remote", "set-head", "origin", "main"]);
  git(root, ["clone", "--quiet", remote, other]);
  /** Another commit lands on the remote; unless `fetch` is false, the checkout's last fetch sees it. */
  const advance = async (path = "b.md", content = "b\n", fetch = true) => {
    git(other, ["pull", "--quiet", "--ff-only", "origin", "main"]);
    const sha = await commit(other, path, content);
    git(other, ["push", "--quiet", "origin", "main"]);
    if (fetch) git(checkout, ["fetch", "--quiet", "origin"]);
    return sha;
  };
  const head = () => git(checkout, ["rev-parse", "HEAD"]);
  return { checkout, other, advance, head };
}

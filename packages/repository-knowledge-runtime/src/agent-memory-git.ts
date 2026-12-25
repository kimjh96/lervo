// The base branch as agent memory upkeep reads it (ADR-0693 decision 5, ADR-0726 decision 4):
// reverts and deleted paths put entries to rest only on what the base branch holds.
import { execFile } from "@lervo/bounded-process";

import { MAXIMUM_PER_ITEM_RECORD_BYTES } from "./instruction-capture-private-file.js";

export const AGENT_MEMORY_STATE_ROOT = ".lervo/state/knowledge/agent-memory";
/**
 * The bound for a record there that keeps something for every entry. Such a record grows with the
 * entries, so the default bound of a private record is too small for it: at 3,208 entries
 * `unused.json` held 422 KB and read as absent (ADR-0951).
 */
export const AGENT_MEMORY_STATE_BYTES = MAXIMUM_PER_ITEM_RECORD_BYTES;

export function git(
  root: string,
  args: string[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ ok: boolean; out: string }> {
  return new Promise((resolveRun) => {
    execFile(
      "git",
      args,
      { cwd: root, env, timeout: 20_000, maxBuffer: 16 * 1024 * 1024 },
      (error, out) => resolveRun({ ok: error === null, out: String(out) }),
    );
  });
}

/** The base branch: the one `origin/HEAD` names, else a local `main`; null when neither exists. */
export async function baseRef(root: string): Promise<string | null> {
  const remote = await git(root, ["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"]);
  if (remote.ok && remote.out.trim() !== "") return remote.out.trim();
  return (await git(root, ["rev-parse", "--verify", "--quiet", "refs/heads/main"])).ok
    ? "refs/heads/main"
    : null;
}

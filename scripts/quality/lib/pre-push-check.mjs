// The lervo repository's pre-push check (ADR-0704) for one push: which branches it carries, what
// each changed since its base, and the result of the checks planned for that change.
import { existsSync } from "node:fs";
import { access } from "node:fs/promises";
import { resolve } from "node:path";

import {
  changedPaths,
  gitPort,
  pushBase,
  refreshDefaultBranch,
  worktreeMismatch,
} from "./pre-push-git.mjs";
import { isBranchPush, parsePushedRefs, planPrePushChecks } from "./pre-push-plan.mjs";
import { runPrePushChecks } from "./pre-push-run.mjs";

/** The pushed branches, or the checked-out branch as a push would name it when run by hand. */
async function pushedBranches(git, input) {
  const refs = parsePushedRefs(input);
  if (input.trim() !== "") return refs;
  const branch = await git.tryRun(["symbolic-ref", "--quiet", "HEAD"]);
  const head = (await git.run(["rev-parse", "HEAD"])).trim();
  const name = branch ?? "refs/heads/HEAD";
  return [{ localRef: name, localSha: head, remoteRef: name, remoteSha: "" }];
}

/**
 * Checks every pushed branch. Returns the outcome; a refusal or failure has a `code` the record
 * keeps and a `message` that is only shown. `baseFetched` is false when the base was compared with
 * the last fetched default branch.
 */
export async function checkPush({ repositoryRoot, remote, input, report }) {
  const git = gitPort(repositoryRoot);
  const refs = await pushedBranches(git, input);
  for (const ref of refs.filter((candidate) => !isBranchPush(candidate)))
    report(`pre-push: ${ref.remoteRef} is not a branch; it carries no commits to check.\n`);
  const branches = refs.filter(isBranchPush);
  if (branches.length === 0) return { outcome: "passed", refs: [], checks: [] };
  try {
    await access(resolve(repositoryRoot, "node_modules/.bin/eslint"));
  } catch {
    return {
      outcome: "refused",
      code: "dependencies_missing",
      message: "Dependencies are not installed; run `pnpm install`.",
    };
  }
  const defaultBranch = await refreshDefaultBranch(git, remote);
  if (!defaultBranch.fetched)
    report(
      `pre-push: could not fetch ${defaultBranch.remote}'s ${defaultBranch.branch}; comparing with the last one fetched.\n`,
    );
  const baseFetched = defaultBranch.fetched;
  const recorded = [];
  const checks = [];
  for (const ref of branches) {
    const mismatch = await worktreeMismatch(git, ref);
    if (mismatch !== null) return { outcome: "refused", ...mismatch, refs: recorded, baseFetched };
    const base = await pushBase(git, ref, defaultBranch);
    if (base === null)
      return {
        outcome: "refused",
        code: "no_shared_history",
        message: `${ref.localRef} shares no history with ${defaultBranch.tracking}.`,
        refs: recorded,
        baseFetched,
      };
    recorded.push({ remoteRef: ref.remoteRef, localSha: ref.localSha, base });
    const paths = await changedPaths(git, base, ref.localSha);
    report(
      `pre-push: ${ref.remoteRef} changes ${paths.length} path(s) since ${base.slice(0, 12)}.\n`,
    );
    checks.push(
      ...(await runPrePushChecks(
        repositoryRoot,
        planPrePushChecks({
          base,
          head: ref.localSha,
          changedPaths: paths,
          // The worktree is the pushed commit, checked above.
          existing: (path) => existsSync(resolve(repositoryRoot, path)),
          defaultBranch,
        }),
        report,
      )),
    );
  }
  const failed = checks.filter((result) => result.outcome === "failed").map((result) => result.id);
  return {
    outcome: failed.length === 0 ? "passed" : "failed",
    ...(failed.length === 0
      ? {}
      : { code: "checks_failed", message: `Failed: ${failed.join(", ")}.` }),
    refs: recorded,
    baseFetched,
    checks,
  };
}

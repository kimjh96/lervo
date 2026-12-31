// What Git says two commits differ in, for the steps that follow a merge (ADR-1192).
import { LandingGitError } from "./landing-git-merge.mjs";
import { fetchMissing } from "./landing-git-objects.mjs";

/** The paths in which the commits `before` and `after` differ, with commits not here yet fetched. */
export function changedPaths({ git, before, after }) {
  const run = (...args) => {
    const { status, stdout, stderr } = git(args);
    if (status !== 0) throw new LandingGitError(args, stderr);
    return stdout;
  };
  fetchMissing({ git, run, commits: [before, after] });
  return run("diff", "--no-renames", "--name-only", "-z", before, after)
    .split("\0")
    .filter(Boolean);
}

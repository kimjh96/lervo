// ADR-0737: the commit `lervo work wait --landed` waits for the default branch to hold. Git must
// know it, so a made-up name never makes a wait, and it must not be on the default branch yet, so a
// wait that is met already is never handed.
import { CommandFailure } from "./command-error-output.js";
import { commitNamed } from "./work-commits.js";
import { onDefaultBranch } from "./work-landed.js";

/** The full ID of the commit a landed wait waits for, or a refusal with a fixed code. */
export async function commitToAwait(root: string, name: string): Promise<string> {
  const commit = await commitNamed(root, name);
  if (commit === null)
    throw new CommandFailure(
      "work_commit_unknown",
      `${name} is not a commit of this repository. If it was pushed from elsewhere, run \`git fetch\` and try again.`,
    );
  if ((await onDefaultBranch(root, [commit])).has(commit))
    throw new CommandFailure(
      "work_commit_landed",
      `The default branch holds ${commit} already, so nothing is left to wait for. Go on.`,
    );
  return commit;
}

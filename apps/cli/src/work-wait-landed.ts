// ADR-0737: the commit `lervo work wait --landed` waits for the default branch to hold. Git must
// know it, so a made-up name never makes a wait, and it must not be on the default branch yet, so a
// wait that is met already is never handed. Git must also answer for the default branch, so a wait
// that could never be met is never handed (pli_20e2ba47).
import { messageText } from "@lervo/message-catalog";

import { CommandFailure } from "./command-error-output.js";
import { commitNamed } from "./work-commits.js";
import { DEFAULT_BRANCH_REFS, onDefaultBranch } from "./work-landed.js";

/** The full ID of the commit a landed wait waits for, or a refusal with a fixed code. */
export async function commitToAwait(root: string, name: string): Promise<string> {
  const commit = await commitNamed(root, name);
  if (commit === null)
    throw new CommandFailure(
      "work_commit_unknown",
      messageText("workWait.commitUnknown", { name }),
    );
  const reading = await onDefaultBranch(root, [commit]);
  if (reading.held.has(commit))
    throw new CommandFailure(
      "work_commit_landed",
      messageText("workWait.commitLanded", { commit }),
    );
  const [localRef, trackingRef] = DEFAULT_BRANCH_REFS;
  if (reading.unknown.has(commit))
    throw new CommandFailure(
      "work_default_branch_unknown",
      messageText("workWait.defaultBranchUnknown", { commit, localRef, trackingRef }),
    );
  return commit;
}

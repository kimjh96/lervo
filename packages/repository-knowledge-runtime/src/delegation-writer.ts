import { promisify } from "node:util";

import { execFile } from "@lervo/bounded-process";
import { knowledgeOutputCommitGrant } from "./convergence-owner-fence.js";
import { CONVERGENCE_DELEGATION_PATH } from "./delegation-contract.js";

const execute = promisify(execFile);

/** How long the look at `HEAD` may take; a continuity turn, and what waits for it, waits for this. */
const TRACKED_LOOK_MILLISECONDS = 10_000;

/**
 * ADR-0478: who may write this checkout's delegation now. Exactly one host renews or rebinds a
 * repository's delegation: the convergence owner, which is the host the ADR-0466 commit grant
 * allows (the Hub lease holder, a standalone owner, or an unconfigured single host).
 *
 * - `owner`: renews and rebinds under the host policy.
 * - `follower`: another host owns the repository and the delegation file is host-local, so this
 *   host adopts the owner's term from the owner's Hub host record.
 * - `replica_follower`: another host owns the repository and `HEAD` tracks the delegation file,
 *   so it is shared repository content; the repository replica carries the owner's exact bytes
 *   and this host writes nothing.
 */
export type DelegationWriter = "owner" | "follower" | "replica_follower";

/**
 * Whether `HEAD` tracks the delegation path; an unborn or unreadable history tracks nothing. A look
 * past its time throws: who writes the delegation is then unknown, and the turn is tried again.
 */
export async function delegationTrackedAtHead(repositoryRoot: string): Promise<boolean> {
  try {
    const { stdout } = await execute(
      "git",
      ["-C", repositoryRoot, "ls-tree", "--name-only", "HEAD", "--", CONVERGENCE_DELEGATION_PATH],
      { maxBuffer: 64 * 1024, timeout: TRACKED_LOOK_MILLISECONDS },
    );
    return stdout.trim() === CONVERGENCE_DELEGATION_PATH;
  } catch (error) {
    if ((error as { killed?: boolean }).killed === true) throw error;
    return false;
  }
}

export async function observeDelegationWriter(
  repositoryRoot: string,
  now: number,
): Promise<DelegationWriter> {
  if ((await knowledgeOutputCommitGrant(repositoryRoot, now)).allowed) return "owner";
  return (await delegationTrackedAtHead(repositoryRoot)) ? "replica_follower" : "follower";
}

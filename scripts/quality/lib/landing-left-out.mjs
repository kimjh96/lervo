// The heads a landing could not join because they conflict (ADR-1222). What each conflicts with is
// decided while the landing is built, so its requester hears it then, not when the landing has ended.
import { LandingGitError } from "./landing-git-merge.mjs";
import { leftQueueDescription } from "./landing-notices.mjs";

/**
 * What `head` conflicts with, after it did not join the `members` that stand on `main`: `withMain`,
 * or `withNumber`, the first member that alone conflicts with it, which is undefined when only the
 * members together do. `error` says instead that Git could not tell.
 */
export async function conflictOf({ github, head, members, main }) {
  if (members.length === 0) return { withMain: true };
  try {
    const commits = [main, ...members.map((member) => member.head)];
    const other = await github.firstConflict({ head, commits });
    if (other === main) return { withMain: true };
    return { withNumber: members.find((member) => member.head === other)?.number };
  } catch (error) {
    if (!(error instanceof LandingGitError)) throw error;
    return { error };
  }
}

/**
 * Takes the heads of `leftOut` out of the queue, each with the head it conflicts with. This is said
 * only once those heads do land: a landing that never opened keeps nobody out.
 */
export async function endLeftOut({ github, leftOut }) {
  for (const { head, withNumber } of leftOut)
    await github.writeStatus(
      head,
      "failure",
      leftQueueDescription("conflictsWithHead", { number: withNumber }),
    );
}

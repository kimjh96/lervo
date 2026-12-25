// The commit a verification measures a checkout's change from. Whoever makes a checkout for
// convergence, or moves it, records that commit; it cannot be read back later, because HEAD moves
// with the stage's own commits and its log keeps every move of a long-lived view.
// `scripts/distribution/changed-verification/git-changes.mjs` reads the same ref before anything is
// built, so it repeats the name; the tests of the view and of canonical integration read it there.
import { viewGit } from "./knowledge-store-view-git.js";

/** Git keeps a `refs/worktree/` ref for one worktree only and removes it with that worktree. */
const VERIFICATION_BASE_REF = "refs/worktree/lervo/verification-base";

export async function recordVerificationBase(checkoutRoot: string, commit: string): Promise<void> {
  await viewGit(checkoutRoot, ["update-ref", VERIFICATION_BASE_REF, commit], "ref");
}

// What Git says of the default branch for some commits (ADR-0737): which of them a ref of `main`
// holds, locally or in the remote's copy as of the last fetch, and for which Git gave no answer.
// The work records' rules decide what holding means; this reads it, and keeps nothing itself.
import { type LandedFollows, type LandedRange, landedRangeKey } from "@lervo/repository-knowledge";

import type { RefAnswersAt, DefaultBranchAnswers } from "./work-default-branch-answers.js";
import { GitRunError, runGit } from "./workspace-base-git.js";

/** A full commit ID, the only name Git is asked about. */
export const COMMIT_ID = /^[a-f0-9]{40,64}$/u;

/** Whether `older` is in the history of `newer`; null when Git could not tell. */
export async function within(root: string, older: string, newer: string): Promise<boolean | null> {
  return runGit(root, ["merge-base", "--is-ancestor", older, newer]).then(
    () => true,
    (error: unknown) => (error instanceof GitRunError && error.code === 1 ? false : null),
  );
}

/**
 * Whether each landed head has the commit its reviewer approved in its history (pli_c1c632c0), for
 * the review of what landed to name. A pair Git gave no answer for is left out, never guessed. So
 * is a "no" in a shallow clone: Git walks only up to the boundary there, and the approved commit may
 * lie past it (pli_9cb455fb). A "yes" stands in any clone.
 */
export async function landedFollows(
  root: string,
  ranges: readonly LandedRange[],
): Promise<LandedFollows> {
  const follows = new Map<string, boolean>();
  const without: LandedRange[] = [];
  for (const range of ranges) {
    const { approved, head } = range;
    const answer =
      COMMIT_ID.test(approved) && COMMIT_ID.test(head) ? await within(root, approved, head) : null;
    if (answer === true) follows.set(landedRangeKey(range), true);
    else if (answer === false) without.push(range);
  }
  if (without.length > 0 && (await wholeHistory(root)))
    for (const range of without) follows.set(landedRangeKey(range), false);
  return follows;
}

/** Whether Git says the repository holds its whole history; no answer counts as not whole. */
const wholeHistory = (root: string): Promise<boolean> =>
  runGit(root, ["rev-parse", "--is-shallow-repository"]).then(
    (answer) => answer === "false",
    () => false,
  );

/** The remote's copy of the default branch as last fetched; nothing here fetches it. */
export const DEFAULT_TRACKING_REF = "refs/remotes/origin/main";
/** The refs the default branch can mean: the local branch and the remote's copy. */
export const DEFAULT_BRANCH_REFS = ["refs/heads/main", DEFAULT_TRACKING_REF] as const;

/** What Git says of the default branch for some commits (ADR-0737). */
export interface DefaultBranchReading {
  /** The commits a ref of the default branch holds. */
  readonly held: ReadonlySet<string>;
  /**
   * The commits no ref of the default branch answered for: Git cannot read the commit, neither ref
   * is there, or Git failed. Each caller decides what not knowing means; none counts it as held.
   */
  readonly unknown: ReadonlySet<string>;
}

/**
 * ADR-0737: which of these commits the default branch holds, locally or in the remote's copy as of
 * the last fetch, and for which Git gave no answer. No fetch runs: a merge made on the forge is
 * seen after some fetch. `merge-base --is-ancestor` exits 0 for held, 1 for not held, and anything
 * else, 128 for a commit it cannot read or a missing ref, when it cannot tell; only a ref that
 * answered 1 says a commit is not held (pli_20e2ba47). With `kept`, each ref's tip is read once
 * and Git is asked of that tip, and a definite answer is kept while the tip stays (pli_48ffcee4).
 */
export async function onDefaultBranch(
  root: string,
  commits: readonly string[],
  kept?: DefaultBranchAnswers,
): Promise<DefaultBranchReading> {
  const held = new Set<string>();
  const unknown = new Set<string>();
  const asked = [...new Set(commits)];
  const at =
    kept === undefined || !asked.some((commit) => COMMIT_ID.test(commit))
      ? null
      : await kept.at(root, DEFAULT_BRANCH_REFS);
  for (const commit of asked) {
    const answer = await heldByDefaultBranch(root, commit, at);
    if (answer === true) held.add(commit);
    else if (answer === null) unknown.add(commit);
  }
  return { held, unknown };
}

/**
 * Whether a ref of the default branch holds the commit: true once one does, false when none does
 * and one said so, and null when no ref answered. `at` keeps what each ref answered and never that
 * one did not, so a ref Git failed on, which may hold the commit, is asked again (Orin, pli_c42a909c).
 */
export async function heldByDefaultBranch(
  root: string,
  commit: string,
  at: RefAnswersAt | null,
): Promise<boolean | null> {
  if (!COMMIT_ID.test(commit)) return null;
  return askDefaultBranch(commit, at, (tip) => within(root, commit, tip));
}

/**
 * What the refs of the default branch answer to `ask`, a question named `key` about the tip each
 * names: the rule and the keeping of {@link heldByDefaultBranch}.
 */
export async function askDefaultBranch(
  key: string,
  at: RefAnswersAt | null,
  ask: (tip: string) => Promise<boolean | null>,
): Promise<boolean | null> {
  const answers: (boolean | null)[] = [];
  for (const ref of DEFAULT_BRANCH_REFS) {
    const answer = at === null ? await ask(ref) : await answerAt(at, key, ref, ask);
    if (answer === true) return true;
    answers.push(answer);
  }
  return answers.includes(false) ? false : null;
}

/**
 * Git's answer to the question at the tip the ref named when it was read, kept or asked. A ref that
 * was not there gets no answer, as `merge-base` exits 128 for it, without asking.
 */
async function answerAt(
  at: RefAnswersAt,
  key: string,
  ref: string,
  ask: (tip: string) => Promise<boolean | null>,
): Promise<boolean | null> {
  const known = at.known(ref, key);
  if (known !== undefined) return known;
  const tip = at.tip(ref);
  if (tip === undefined) return null;
  const answer = await ask(tip);
  at.keep(ref, key, answer);
  return answer;
}

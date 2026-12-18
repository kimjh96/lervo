// Git's answers to whether a ref of the default branch holds a commit, kept while that ref's tip
// stays where it was. `merge-base --is-ancestor <commit> <ref>` depends only on the commit and the
// commit the ref names, so the same tip gives the same answer; a moved tip drops what was kept. The
// work room asks this for the same commits at every look (pli_48ffcee4).
import { runGit } from "./workspace-base-git.js";

/** How many answers one ref keeps at most; past it, the oldest go first. */
export const DEFAULT_BRANCH_ANSWERS_KEPT = 1024;

interface RefAnswers {
  readonly tip: string;
  readonly answers: Map<string, boolean>;
}

/** What one reading of a repository's refs knows and keeps. */
export interface RefAnswersAt {
  /** The commit the ref named when it was read; undefined when it is not there. */
  tip(ref: string): string | undefined;
  /** Git's kept answer for the commit at this ref's tip; undefined when none is kept. */
  known(ref: string, commit: string): boolean | undefined;
  /** Keeps Git's answer; a null answer, which says Git could not tell, is never kept. */
  keep(ref: string, commit: string, answer: boolean | null): void;
}

export class DefaultBranchAnswers {
  readonly #byRoot = new Map<string, Map<string, RefAnswers>>();

  /**
   * Reads where the refs point now, with one Git call, and drops the answers of each ref that moved
   * or is gone; null when Git cannot read the refs, and nothing is known or kept.
   */
  async at(root: string, refs: readonly string[]): Promise<RefAnswersAt | null> {
    const tips = await refTips(root, refs);
    if (tips === null) {
      this.#byRoot.delete(root);
      return null;
    }
    const kept = this.#byRoot.get(root) ?? new Map<string, RefAnswers>();
    for (const [ref, answers] of kept) if (tips.get(ref) !== answers.tip) kept.delete(ref);
    for (const [ref, tip] of tips) if (!kept.has(ref)) kept.set(ref, { tip, answers: new Map() });
    this.#byRoot.set(root, kept);
    // This reading's tips: a later reading that drops one leaves this reading's answers apart.
    const read = new Map(kept);
    return {
      tip: (ref) => read.get(ref)?.tip,
      known: (ref, commit) => read.get(ref)?.answers.get(commit),
      keep: (ref, commit, answer) => {
        const answers = read.get(ref)?.answers;
        if (answers === undefined || answer === null) return;
        answers.set(commit, answer);
        if (answers.size > DEFAULT_BRANCH_ANSWERS_KEPT)
          answers.delete(answers.keys().next().value!);
      },
    };
  }
}

/** The commit each ref that is there names; null when Git could not read them. */
async function refTips(root: string, refs: readonly string[]): Promise<Map<string, string> | null> {
  const out = await runGit(root, [
    "for-each-ref",
    "--format=%(refname) %(objectname)",
    ...refs,
  ]).catch(() => null);
  if (out === null) return null;
  const tips = new Map<string, string>();
  for (const line of out.split("\n")) {
    const [ref, tip] = line.trim().split(" ");
    if (ref !== undefined && tip !== undefined && refs.includes(ref)) tips.set(ref, tip);
  }
  return tips;
}

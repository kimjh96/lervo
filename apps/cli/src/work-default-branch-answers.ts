// Git's answers that a ref of the default branch holds a commit, kept while that ref's tip stays
// where it was. `merge-base --is-ancestor <commit> <ref>` depends on the commit, the commit the ref
// names, and the history Git can walk from it. A moved tip drops what was kept. Only `held` is kept:
// deepening a shallow clone keeps the tip and turns a `not held` at the shallow boundary into `held`
// (Orin, #1827), while more history never takes a parent away. Replace refs can rewrite a parent
// either way, so any change to them drops every answer of the repository. The work room asks this
// for the same commits at every look, and the merged ones grow with history (pli_48ffcee4).
import { runGit } from "./workspace-base-git.js";

/** How many answers one ref keeps at most; past it, the oldest go first. */
export const DEFAULT_BRANCH_ANSWERS_KEPT = 1024;

interface RefAnswers {
  readonly tip: string;
  /** The commits Git said the tip holds. */
  readonly held: Set<string>;
}

interface RootAnswers {
  /** Each replace ref with the commit it names, as one string; empty when there are none. */
  readonly replaced: string;
  readonly refs: Map<string, RefAnswers>;
}

/** What one reading of a repository's refs knows and keeps. */
export interface RefAnswersAt {
  /** The commit the ref named when it was read; undefined when it is not there. */
  tip(ref: string): string | undefined;
  /** True when Git said this ref's tip holds the commit; undefined when that must be asked. */
  known(ref: string, commit: string): true | undefined;
  /** Keeps Git's answer when it is `held`; `not held` and null, which says Git could not tell, are asked again. */
  keep(ref: string, commit: string, answer: boolean | null): void;
}

export class DefaultBranchAnswers {
  readonly #byRoot = new Map<string, RootAnswers>();

  /**
   * Reads where the refs and the replace refs point now, with one Git call, and drops the answers of
   * each ref that moved or is gone, or all of them when the replace refs changed; null when Git
   * cannot read the refs, and nothing is known or kept.
   */
  async at(root: string, refs: readonly string[]): Promise<RefAnswersAt | null> {
    const read = await refTips(root, refs);
    if (read === null) {
      this.#byRoot.delete(root);
      return null;
    }
    const before = this.#byRoot.get(root);
    const kept = before?.replaced === read.replaced ? before.refs : new Map<string, RefAnswers>();
    for (const [ref, answers] of kept) if (read.tips.get(ref) !== answers.tip) kept.delete(ref);
    for (const [ref, tip] of read.tips) if (!kept.has(ref)) kept.set(ref, { tip, held: new Set() });
    this.#byRoot.set(root, { replaced: read.replaced, refs: kept });
    // This reading's tips: a later reading that drops one leaves this reading's answers apart.
    const reading = new Map(kept);
    return {
      tip: (ref) => reading.get(ref)?.tip,
      known: (ref, commit) => (reading.get(ref)?.held.has(commit) === true ? true : undefined),
      keep: (ref, commit, answer) => {
        const held = reading.get(ref)?.held;
        if (held === undefined || answer !== true) return;
        held.add(commit);
        if (held.size > DEFAULT_BRANCH_ANSWERS_KEPT) held.delete(held.values().next().value!);
      },
    };
  }
}

const REPLACE_REFS = "refs/replace/";

/**
 * The commit each ref that is there names, and the replace refs with theirs as one string; null
 * when Git could not read them.
 */
async function refTips(
  root: string,
  refs: readonly string[],
): Promise<{ tips: Map<string, string>; replaced: string } | null> {
  const out = await runGit(root, [
    "for-each-ref",
    "--format=%(refname) %(objectname)",
    ...refs,
    REPLACE_REFS,
  ]).catch(() => null);
  if (out === null) return null;
  const tips = new Map<string, string>();
  const replaced: string[] = [];
  for (const line of out.split("\n")) {
    const [ref, tip] = line.trim().split(" ");
    if (ref === undefined || tip === undefined) continue;
    if (refs.includes(ref)) tips.set(ref, tip);
    else if (ref.startsWith(REPLACE_REFS)) replaced.push(`${ref} ${tip}`);
  }
  return { tips, replaced: replaced.sort().join("\n") };
}

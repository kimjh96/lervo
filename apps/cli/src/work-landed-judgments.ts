// What a work look already judged of a result commit's landing, kept while the default branch's tips
// and history stay (pli_552afa3b). A merge's parents, Git's own merge of them, and whether one commit
// holds another never change for the same commits under the same history; whether the default branch
// holds a later commit changes only with its tips. So a judgment made while every Git call answered
// stands until a tip moves or the history changes. On 2026-12-19 every look of ~/Lervo/lervo judged
// the same open results again, about 0.55 s of landedBy each, though main had not moved.
import type { DefaultBranchAnswers, RefAnswersAt } from "./work-default-branch-answers.js";

/** How many judgments of each kind one repository keeps at most; past it, the oldest go first. */
const LANDED_JUDGMENTS_KEPT = 1024;

/** What one reading of a repository keeps of its judgments, as values of `One` and `Pair`. */
export interface LandedJudgmentsAt<One, Pair> {
  /** The default branch's answers at the same tips. */
  readonly answers: RefAnswersAt;
  one(commit: string): One | undefined;
  keepOne(commit: string, judged: One): void;
  pair(commit: string, other: string): Pair | undefined;
  keepPair(commit: string, other: string, judged: Pair): void;
}

interface RootJudgments<One, Pair> {
  readonly state: string;
  readonly one: Map<string, One>;
  readonly pairs: Map<string, Pair>;
}

export class LandedJudgments<One, Pair> {
  readonly #byRoot = new Map<string, RootJudgments<One, Pair>>();

  constructor(
    private readonly answers: DefaultBranchAnswers,
    private readonly bound = LANDED_JUDGMENTS_KEPT,
  ) {}

  /**
   * Reads the default branch's tips and history, and drops every judgment of the repository when
   * either changed; null when they cannot be read, and nothing is known or kept.
   */
  async at(root: string, refs: readonly string[]): Promise<LandedJudgmentsAt<One, Pair> | null> {
    const answers = await this.answers.at(root, refs);
    if (answers === null) {
      this.#byRoot.delete(root);
      return null;
    }
    const before = this.#byRoot.get(root);
    const kept =
      before?.state === answers.state
        ? before
        : { state: answers.state, one: new Map<string, One>(), pairs: new Map<string, Pair>() };
    this.#byRoot.set(root, kept);
    const pairKey = (commit: string, other: string) => `${commit} ${other}`;
    const bound = this.bound;
    return {
      answers,
      one: (commit) => kept.one.get(commit),
      keepOne: (commit, judged) => keep(kept.one, commit, judged, bound),
      pair: (commit, other) => kept.pairs.get(pairKey(commit, other)),
      keepPair: (commit, other, judged) => keep(kept.pairs, pairKey(commit, other), judged, bound),
    };
  }
}

function keep<Value>(kept: Map<string, Value>, key: string, value: Value, bound: number): void {
  kept.delete(key);
  kept.set(key, value);
  if (kept.size > bound) kept.delete(kept.keys().next().value!);
}

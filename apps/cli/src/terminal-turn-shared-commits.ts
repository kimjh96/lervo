import { WorkDeadlineExceededError } from "@lervo/repository-knowledge";
import { baseBranchElsewhere } from "@lervo/repository-knowledge-runtime";

import { gitTimeLimit } from "./terminal-commit-file-hashes.js";
import { refSteps, turnGit, type RefStep } from "./terminal-turn-git.js";

/** A commit the turn brought its checkout to, by creating it or by moving its branch to it. */
export type TakenCommit = Pick<RefStep, "hash" | "time">;

/** The parents of each commit the walk may enter; a commit outside it is not followed. */
type Parents = ReadonlyMap<string, readonly string[]>;

/** Every commit `from` reaches, `from` included, through commits that `enters` lets in. */
function reached(
  parents: Parents,
  from: readonly string[],
  enters: (hash: string) => boolean = () => true,
): Set<string> {
  const found = new Set<string>();
  const waiting = [...from];
  for (let hash = waiting.pop(); hash !== undefined; hash = waiting.pop()) {
    const next = parents.get(hash);
    if (next === undefined || found.has(hash) || !enters(hash)) continue;
    found.add(hash);
    waiting.push(...next);
  }
  return found;
}

/**
 * The commits the base branch held before this checkout did. Each step of the base brought in what
 * it reaches and earlier steps did not. What this turn had reached by then from any commit it had
 * taken is its own work landing, whoever lands it and by whichever commit; the rest came from
 * someone else. Reflogs keep whole seconds, so of what the turn took within the second of a step,
 * only a commit the step itself brought in counts as taken before it.
 */
function commitsSharedOnBase(
  parents: Parents,
  baseSteps: readonly RefStep[],
  taken: readonly TakenCommit[],
): Set<string> {
  const held = new Set<string>();
  const had = new Set<string>();
  const shared = new Set<string>();
  for (const step of baseSteps) {
    const arrived = reached(parents, [step.hash], (hash) => !held.has(hash));
    const before = taken.filter(
      ({ hash, time }) => time < step.time || (time === step.time && arrived.has(hash)),
    );
    const hashes = before.map(({ hash }) => hash);
    for (const hash of reached(parents, hashes, (hash) => !had.has(hash))) had.add(hash);
    for (const hash of arrived) {
      held.add(hash);
      if (!had.has(hash)) shared.add(hash);
    }
  }
  return shared;
}

/**
 * Each step the local base branch took from `started` to `ended`, oldest first. A later step would
 * judge a turn read after its end differently than at it. Empty on the base branch itself, where
 * every commit made or merged is at once, and when Git keeps no reflog of it: when it got a commit
 * is then unknown, so it tells nothing.
 */
async function baseStepsOfTurn(
  root: string,
  started: number,
  ended: number,
  deadlineAt: number | undefined,
): Promise<RefStep[]> {
  const base = await baseBranchElsewhere(root, gitTimeLimit(deadlineAt));
  if (base === null) return [];
  let steps: RefStep[];
  try {
    steps = await refSteps(root, `refs/heads/${base}`, deadlineAt);
  } catch (error) {
    if (error instanceof WorkDeadlineExceededError) throw error;
    // A base known only from the remote has no local branch.
    return [];
  }
  return steps
    .filter(({ hash, time }) => hash !== "" && time >= started && time <= ended)
    .reverse();
}

/**
 * The commits of `heads` that nothing shared holds. A commit on a remote is shared, and so is one
 * the local base branch held before this checkout took it: a team that lands its work on a local
 * `main` without pushing shares it there (pli_c670f2c3).
 */
export async function unsharedCommits(input: {
  root: string;
  heads: readonly string[];
  preparedHead: string;
  taken: readonly TakenCommit[];
  started: number;
  ended: number;
  deadlineAt: number | undefined;
}): Promise<Set<string>> {
  const { root, heads, preparedHead, taken, started, ended, deadlineAt } = input;
  const baseSteps = await baseStepsOfTurn(root, started, ended, deadlineAt);
  // A commit the turn took and left, as a rebase leaves a merge, still tells what it had reached.
  const tips = new Set([...heads, ...[...baseSteps, ...taken].map(({ hash }) => hash)]);
  const listing = await turnGit(
    root,
    ["rev-list", "--parents", "--ignore-missing", ...tips, "--not", preparedHead, "--remotes"],
    deadlineAt,
  );
  const parents = new Map(
    listing
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => {
        const [hash = "", ...rest] = line.split(" ");
        return [hash, rest] as const;
      }),
  );
  const shared = commitsSharedOnBase(parents, baseSteps, taken);
  return new Set([...reached(parents, heads)].filter((hash) => !shared.has(hash)));
}

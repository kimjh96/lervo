import { WorkDeadlineExceededError } from "@lervo/repository-knowledge";
import { baseBranchElsewhere } from "@lervo/repository-knowledge-runtime";

import { gitTimeLimit } from "./terminal-commit-file-hashes.js";
import { refSteps, turnGit, type RefStep } from "./terminal-turn-git.js";

/** A commit the turn brought its checkout to, by creating it or by moving its branch to it. */
export interface TakenCommit {
  hash: string;
  time: number;
  created: boolean;
}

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
 * it reaches and earlier steps did not. Of those, the ones under a commit this turn had already
 * taken are the turn landing its own work, a subagent's branch it merged included; the rest came
 * from someone else. A commit the turn created proves that order by being there at all; one it only
 * moved to is told by the time of both steps.
 */
export function commitsSharedOnBase(
  parents: Parents,
  baseSteps: readonly RefStep[],
  taken: readonly TakenCommit[],
): Set<string> {
  const held = new Set<string>();
  const shared = new Set<string>();
  for (const step of baseSteps) {
    const arrived = reached(parents, [step.hash], (hash) => !held.has(hash));
    const landed = reached(
      parents,
      taken
        .filter(({ hash, time, created }) => arrived.has(hash) && (created || time <= step.time))
        .map(({ hash }) => hash),
      (hash) => arrived.has(hash),
    );
    for (const hash of arrived) {
      held.add(hash);
      if (!landed.has(hash)) shared.add(hash);
    }
  }
  return shared;
}

/**
 * What the local base branch held as the turn began and each step it took until `ended`, oldest
 * first. Empty on the base branch itself, where every commit made or merged is at once, and when
 * Git keeps no reflog of it: when it got a commit is then unknown, so it tells nothing.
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
  const known = steps.filter(
    ({ hash, time }) => hash !== "" && Number.isFinite(time) && time <= ended,
  );
  const before = known.findIndex(({ time }) => time < started);
  return (before < 0 ? known : known.slice(0, before + 1)).reverse();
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
  const tips = new Set([...heads, ...baseSteps.map(({ hash }) => hash)]);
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

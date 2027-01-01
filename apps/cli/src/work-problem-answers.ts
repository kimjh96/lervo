// What Git says of the approvals given after a problem (pli_d1b5974c): whether the approved commit is
// newer than the one the problem was found on, and what the work's result landed. The work records'
// rules decide what that means; this reads it, and keeps nothing itself.
import {
  approvedSinceKey,
  type ProblemAnswers,
  type ProblemQuestion,
} from "@lervo/repository-knowledge";

import { COMMIT_ID, within } from "./work-default-branch.js";
import { landedBy } from "./work-landed.js";
import { runGit } from "./workspace-base-git.js";

/** The committer times of both commits, in seconds; null when Git cannot read either. */
async function committedAt(root: string, left: string, right: string): Promise<number[] | null> {
  const shown = await runGit(root, ["show", "-s", "--format=%ct", left, right]).catch(() => null);
  const times = shown?.split("\n").map(Number) ?? [];
  return times.length === 2 && times.every(Number.isSafeInteger) ? times : null;
}

/**
 * Whether `approved` is newer than `problem`: it has it in its history, or the two parted and it was
 * committed later, as a rebase of the fix is. False also when Git gave no answer.
 */
async function isNewer(root: string, problem: string, approved: string): Promise<boolean> {
  if (!COMMIT_ID.test(problem) || !COMMIT_ID.test(approved)) return false;
  const follows = await within(root, problem, approved);
  if (follows !== false) return follows === true;
  // An older commit can carry a later time, when a clock was wrong; its place in history decides.
  if ((await within(root, approved, problem)) !== false) return false;
  const times = await committedAt(root, problem, approved);
  return times !== null && times[1]! > times[0]!;
}

/** Git's answers for these problems; it reads what a result landed only when no approval is newer. */
export async function readProblemAnswers(
  root: string,
  questions: readonly ProblemQuestion[],
): Promise<ProblemAnswers> {
  const newer = new Set<string>();
  const landed = new Map<string, readonly string[]>();
  const asked = new Map<string, boolean>();
  for (const { problem, approved, result } of questions) {
    let answered = false;
    for (const commit of approved) {
      const key = approvedSinceKey(problem, commit);
      const known = asked.get(key) ?? (await isNewer(root, problem, commit));
      asked.set(key, known);
      if (!known) continue;
      newer.add(key);
      answered = true;
      break;
    }
    if (answered || result === null) continue;
    const read = await landedBy(root, [{ commit: result, approved }]);
    const carried = read.landed.covering.get(result) ?? [];
    landed.set(result, [...new Set([...(landed.get(result) ?? []), ...carried])]);
  }
  return { newer, landed: { covering: landed, before: new Map() } };
}

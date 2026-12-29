// ADR-1123: the commit an agent names as holding the correction of a break. The review reads the
// break's file there, so it is a commit Git has, and one whose history changed that file after the
// commit that wrote the break: any other lacks the line without a correction.
import { readWrittenRecord } from "@lervo/repository-knowledge-runtime";

import { turnGit, unlessGitFails } from "./terminal-turn-git.js";
import { commitsOutside } from "./written-carried-commits.js";

/** How long Git may take for each of its answers; an agent waits for the command. */
const GIT_MS = 5_000;

export type CorrectionCommit =
  | { status: "found"; commit: string }
  /** Git finds no commit of that name here. */
  | { status: "unknown" }
  /** It wrote the break, or comes before the commit that did. */
  | { status: "before_break" }
  /** Nothing in its history after the break changed the break's file. */
  | { status: "file_unchanged" };

/** What `name` stands for as the correction of the break `breakId` in this checkout's record. */
export async function correctionCommit(
  { evidenceRoot, executionRoot }: { evidenceRoot: string; executionRoot: string },
  breakId: string,
  name: string,
): Promise<CorrectionCommit> {
  const args = ["rev-parse", "--verify", "--quiet", "--end-of-options", `${name}^{commit}`];
  const said = await unlessGitFails(turnGit(executionRoot, args, performance.now() + GIT_MS));
  const commit = said?.trim() ?? "";
  if (commit === "") return { status: "unknown" };
  const record = await readWrittenRecord(evidenceRoot, executionRoot);
  const told = record?.breaks.find(({ id }) => id === breakId);
  // A break this record does not hold is refused where the answer is recorded.
  if (told === undefined) return { status: "found", commit };
  const deadlineAt = performance.now() + GIT_MS;
  const [after, changed] = await Promise.all([
    commitsOutside(executionRoot, told.commit, [commit], deadlineAt),
    turnGit(
      executionRoot,
      [
        ...["rev-list", "--ignore-missing", "--max-count=1", commit, "--not", told.commit],
        ...["--", `:(top,literal)${told.path}`],
      ],
      deadlineAt,
    ),
  ]);
  if (after.length === 0) return { status: "before_break" };
  return changed.trim() === "" ? { status: "file_unchanged" } : { status: "found", commit };
}

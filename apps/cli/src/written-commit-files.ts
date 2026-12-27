// ADR-0968: what Git says a checkout's new commits wrote. Only commits made there count: a merge, a
// rebase, a pull, and a switch bring text that was written elsewhere.
import { movedLinesAsContext, type WrittenFile } from "@lervo/repository-knowledge";

import { createdCommits } from "./terminal-turn-authored-files.js";
import { turnGit } from "./terminal-turn-git.js";
import { checkedOutBranch } from "./written-checkout.js";

/** A commit, where HEAD was before it, and the branch it was made on; null for a detached HEAD. */
export interface NewCommit {
  hash: string;
  previous: string | null;
  branch: string | null;
}

const COMMIT_ENTRY = /^commit(?! \(merge\))/u;
/** The form a diff is read in, whatever the repository's or the user's Git configuration says. */
const DIFF_FORM = [
  "--no-renames",
  "--no-ext-diff",
  "--no-textconv",
  "--no-color",
  "--submodule=short",
];
/** The status of a file that became a link, or the other way: Git shows its removal and its addition. */
const TYPE_CHANGE = "T";
/** Lines around each change a judgment reads, as measured for ADR-0968. */
const CONTEXT_LINES = "-U4";

/** The commits made in the checkout at or after `since`, oldest first; it rejects when HEAD's log cannot be read. */
export async function commitsMadeSince(
  root: string,
  since: Date,
  deadlineAt: number,
): Promise<NewCommit[]> {
  // Read before the log: a checkout made after this is in the log, which then names what it left.
  const checkedOut = await checkedOutBranch(root);
  const created = await createdCommits(root, Math.floor(since.getTime() / 1000), deadlineAt);
  if (created === null) throw new Error(`The log of HEAD in ${root} could not be read.`);
  return created
    .filter(({ subject }) => COMMIT_ENTRY.test(subject))
    .map(({ hash, previous, leftBranch }) => ({
      hash,
      previous,
      branch: leftBranch === undefined ? checkedOut : leftBranch,
    }))
    .reverse();
}

/** Whether a file's diff writes a line with text; a removal, a mode change, and a binary file write none. */
const writesLine = (diff: string) => /^@@ [\s\S]*^\+[^\n]*\S/mu.test(diff);

/**
 * The files a commit wrote a line in, each with its diff from where HEAD was before it, so an amended
 * commit gives only the amendment. A line the commit only moved, from any of its files, is context.
 */
export async function writtenFilesOf(
  root: string,
  { hash, previous }: Pick<NewCommit, "hash" | "previous">,
  deadlineAt: number,
): Promise<WrittenFile[]> {
  const compared = (form: string[]) =>
    turnGit(
      root,
      previous === null
        ? ["-c", "log.showRoot=true", "show", "--format=", ...DIFF_FORM, ...form, hash]
        : ["diff", ...DIFF_FORM, ...form, previous, hash],
      deadlineAt,
    );
  const [names, whole] = await Promise.all([
    compared(["--name-status", "-z"]),
    compared(["--patch", CONTEXT_LINES]),
  ]);
  const fields = names.split("\0").filter((field) => field.trim() !== "");
  // Every line of a file's own text starts with a mark, so only a header starts a file.
  const diffs = whole.split(/^(?=diff --git )/mu).filter((diff) => diff.trim() !== "");
  const files: WrittenFile[] = [];
  let shown = 0;
  for (let at = 0; at + 1 < fields.length; at += 2) {
    const count = fields[at] === TYPE_CHANGE ? 2 : 1;
    files.push({ path: fields[at + 1]!, diff: diffs.slice(shown, shown + count).join("") });
    shown += count;
  }
  if (shown !== diffs.length)
    throw new Error(`Commit ${hash} names ${shown} diffs and shows ${diffs.length}.`);
  // Every file is compared, since the one a line left may write none itself.
  return movedLinesAsContext(files).filter(({ diff }) => writesLine(diff));
}

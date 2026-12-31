// Whether an approved commit had landed by a merge of its own before a result was built on it
// (pli_66fd2b3d). One work brought two commits: 7fecd63d91 landed on 2026-12-28 by ce109e5433, and
// f5988c5036, made on a main that held it, landed on 2026-12-30. Each had its own reviewer, and the
// first one's approval kept the result from closing. A fix that lands in the same merge as the
// approved commit is not such a case: its reviewer judges the fix again.
import type { RefAnswersAt } from "./work-default-branch-answers.js";
import { askDefaultBranch, COMMIT_ID, within } from "./work-default-branch.js";
import { runGit } from "./workspace-base-git.js";

/** What Git answers when it could not say; it counts as nothing landed. */
type Unread = "unread";

/**
 * The first parent of the oldest commit on `tip`'s own line, its first parents, that `without` does
 * not have in its history: where that line enters it. Null when the whole line up to `tip` is in it,
 * or no parent is left. It walks only the line's commits since then.
 */
async function lineEntry(
  root: string,
  tip: string,
  without: string,
): Promise<{ readonly parent: string | null } | null | Unread> {
  const lines = await runGit(root, [
    "rev-list",
    "--first-parent",
    "--parents",
    tip,
    `^${without}`,
  ]).catch(() => null);
  if (lines === null) return "unread";
  const oldest = lines.trim().split("\n").at(-1)!;
  return oldest === "" ? null : { parent: oldest.split(" ")[1] ?? null };
}

/** The commit `tip` names, which is a ref's name where no kept answers read the tips. */
const namedBy = (root: string, tip: string): Promise<string | Unread> =>
  runGit(root, ["rev-parse", "--verify", `${tip}^{commit}`]).then(
    (commit) => commit.trim(),
    () => "unread",
  );

/** The first parent of the commit; null when it has none. */
async function firstParent(root: string, commit: string): Promise<string | null | Unread> {
  const line = await runGit(root, ["rev-list", "--parents", "-n", "1", commit]).catch(() => null);
  return line === null ? "unread" : (line.trim().split(" ")[1] ?? null);
}

/**
 * The newest commit of the default branch's own line that the result was built on: in the result's
 * history, and not the result itself, which that line has when the result is the merge that landed.
 */
async function builtOn(root: string, result: string, tip: string): Promise<string | null | Unread> {
  const entry = await lineEntry(root, tip, result);
  if (entry === "unread") return entry;
  const base = entry === null ? await namedBy(root, tip) : entry.parent;
  return base === result ? firstParent(root, result) : base;
}

/** The answer for one tip of the default branch; null when Git could not say. */
async function landedBeforeAt(
  root: string,
  approved: string,
  result: string,
  tip: string,
): Promise<boolean | null> {
  const base = await builtOn(root, result, tip);
  if (base === "unread") return null;
  if (base === null) return false;
  const held = await within(root, approved, base);
  if (held !== true) return held;
  // A commit on the line itself came with no merge, so nothing says what landed together with it.
  const entry = await lineEntry(root, base, approved);
  if (entry === "unread") return null;
  return entry !== null && entry.parent !== approved;
}

/**
 * Whether a merge of the default branch had brought in `approved` before `result` was built on it.
 * False when both came by one merge, when the approved commit is on the branch's own line, or when
 * the result was built on an older main; null when Git gave no answer. An answer is kept, as the
 * branch's others are, while the ref's tip stays.
 */
export async function landedBeforeResult(
  root: string,
  approved: string,
  result: string,
  at: RefAnswersAt | null,
): Promise<boolean | null> {
  if (!COMMIT_ID.test(approved) || !COMMIT_ID.test(result)) return null;
  return askDefaultBranch(`${approved} before ${result}`, at, (tip) =>
    landedBeforeAt(root, approved, result, tip),
  );
}

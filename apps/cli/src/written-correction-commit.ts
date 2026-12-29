// ADR-1123: the commit an agent names as holding the correction of a break. The review reads the
// break's file there, so it is a commit Git has, and one whose history changed that file since the
// commit that wrote the break. A change from before the break corrected nothing, and a history that
// never had the line lacks it without a correction, which the review is told.
import type { OwnerRuleWrittenLineHistory } from "@lervo/repository-knowledge";
import type { WrittenBreak } from "@lervo/repository-knowledge-runtime";

import { turnGit, unlessGitFails } from "./terminal-turn-git.js";
import { commitsOutside } from "./written-carried-commits.js";
import { wholeLinesHolding } from "./written-checkout.js";

/** How long Git may take for each of its answers; an agent waits for the command. */
const GIT_MS = 5_000;
const MILLISECONDS = 1_000;

export type CorrectionCommit =
  | { status: "found"; commit: string }
  /** Git finds no commit of that name here. */
  | { status: "unknown" }
  /** It wrote the break, or comes before the commit that did. */
  | { status: "before_break" }
  /** Nothing in its history changed the break's file since the break. */
  | { status: "file_unchanged" };

type Place = Pick<WrittenBreak, "commit" | "path" | "foundAt">;

const literal = (path: string) => `:(top,literal)${path}`;

/** When the break was committed, in seconds; when it was found where Git no longer has the commit. */
async function writtenAt(root: string, { commit, foundAt }: Place, deadlineAt: number) {
  const args = ["rev-list", "--no-walk", "--timestamp", commit];
  const said = await unlessGitFails(turnGit(root, args, deadlineAt));
  return said === null || said.trim() === ""
    ? Date.parse(foundAt) / MILLISECONDS
    : Number.parseInt(said, 10);
}

/**
 * What `name` stands for as the correction of the break at `place`: `namedIn` is the checkout the
 * agent named it in, whose HEAD is its own, and `root` one that reads for the break.
 */
export async function correctionCommit(
  { namedIn, root }: { namedIn: string; root: string },
  place: Place,
  name: string,
): Promise<CorrectionCommit> {
  const args = ["rev-parse", "--verify", "--quiet", "--end-of-options", `${name}^{commit}`];
  const said = await unlessGitFails(turnGit(namedIn, args, performance.now() + GIT_MS));
  const commit = said?.trim() ?? "";
  if (commit === "") return { status: "unknown" };
  const deadlineAt = performance.now() + GIT_MS;
  const [after, changes, since] = await Promise.all([
    commitsOutside(root, place.commit, [commit], deadlineAt),
    turnGit(
      root,
      [
        ...["rev-list", "--ignore-missing", "--timestamp", commit, "--not", place.commit],
        ...["--", literal(place.path)],
      ],
      deadlineAt,
    ),
    writtenAt(root, place, deadlineAt),
  ]);
  if (after.length === 0) return { status: "before_break" };
  // Each line is a change's time and its commit.
  const changed = changes.split("\n").some((change) => Number.parseInt(change, 10) >= since);
  return changed ? { status: "found", commit } : { status: "file_unchanged" };
}

/**
 * Whether a change `git log --patch` tells of added or took out `line` as a whole, not as a part of
 * another line. A `line` of several, for words that span them, counts by any of them: the search
 * that found the change already matched all.
 */
function changesLine(patch: string, line: string): boolean {
  const parts = new Set(line.split("\n").map((part) => part.trim()));
  return patch
    .split("\n")
    .some((said) => (said[0] === "+" || said[0] === "-") && parts.has(said.slice(1).trim()));
}

/** The file as `commit` holds it; null when that commit, or the file in it, does not read. */
const fileAt = (root: string, commit: string, path: string, deadlineAt: number) =>
  unlessGitFails(turnGit(root, ["show", `${commit}:${path}`], deadlineAt));

/**
 * Whether the break's line stood in its file in the history of `commit`: it is there still, or a
 * change after the break added it or took it out. The line is read whole, as the break's commit
 * wrote it, since the same words may stand elsewhere in the file for another reason. A history that
 * holds that commit and shows neither lost the line where a merge left it out, so it is `unknown`:
 * nothing there shows a correction.
 */
export async function lineHistoryAt(
  root: string,
  { commit: wrote, path, quote }: Pick<WrittenBreak, "commit" | "path" | "quote">,
  commit: string,
): Promise<OwnerRuleWrittenLineHistory> {
  const deadlineAt = performance.now() + GIT_MS;
  const range = [commit, "--not", wrote, "--", literal(path)];
  const linesIn = (text: string | null) => new Set(wholeLinesHolding(text ?? "", quote));
  const written = linesIn(await fileAt(root, wrote, path, deadlineAt));
  // Where Git no longer has the file as it was written, the words are all there is to look for.
  const lines = written.size === 0 ? [quote] : [...written];
  const changed = async (line: string) => {
    const args = ["log", "--format=", "--patch", "--unified=0", `-S${line}`, ...range];
    const patch = await turnGit(root, args, deadlineAt);
    return written.size === 0 ? patch !== "" : changesLine(patch, line);
  };
  const said = await unlessGitFails(
    Promise.all([
      commitsOutside(root, commit, [wrote], deadlineAt),
      fileAt(root, commit, path, deadlineAt),
      Promise.all(lines.map(changed)),
    ]),
  );
  if (said === null) return "unknown";
  const [outside, now, changes] = said;
  const stands = [...linesIn(now)].some((line) => written.size === 0 || written.has(line));
  if (stands || changes.includes(true)) return "stood";
  return outside.length === 0 ? "unknown" : "never_stood";
}

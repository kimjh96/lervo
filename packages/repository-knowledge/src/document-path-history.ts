/**
 * ADR-1152: which paths the history of a commit ever held. What was read is kept, so an observation
 * reads only the commits that came since, and a reading that is cut short goes on where it ended.
 */

import { readPathHistory, writePathHistory } from "./document-path-history-state.js";
import { shallowRepository } from "./document-code-name-history.js";
import { residentGit } from "./document-freshness-resident-git.js";

/** How long one observation reads history; what is left waits for the next one. */
const HISTORY_READ_MILLISECONDS = 60_000;
/** Commits of the main line that one Git call reads, with all that they merged. */
const COMMITS_PER_READ = 200;
const TIMED_OUT = "git_timed_out";

export interface PathHistory {
  /** Every path read so far; one that is here was held, whatever `status` says. */
  paths: ReadonlySet<string>;
  /**
   * `read`: a path that is not in `paths` was never held. `reading`: commits are left to read.
   * `unavailable`: Git did not answer. `shallow`: this clone does not hold the whole history.
   */
  status: "read" | "reading" | "unavailable" | "shallow";
  /** What Git failed with, for `unavailable`. */
  detail?: string;
  /** Why what was read could not be kept, so that the next observation reads it again. */
  notKept?: string;
}

const SHALLOW: PathHistory = { paths: new Set(), status: "shallow" };

/** The code of a failure; its message names folders of this computer, so it is left out. */
function failureCode(error: unknown): string {
  const { killed, code, name } = error as { killed?: unknown; code?: unknown; name?: unknown };
  if (killed === true) return TIMED_OUT;
  return String(code ?? name ?? "unknown");
}

/** Whether `commit` is `of` or one before it; one that Git holds no more is not. */
async function isAncestor(root: string, commit: string, of: string): Promise<boolean> {
  try {
    await residentGit(root, ["merge-base", "--is-ancestor", commit, of]);
    return true;
  } catch (error) {
    // Git answers 1 for no, and 128 for a commit it does not hold.
    const { code } = error as { code?: unknown };
    if (code === 1 || code === 128) return false;
    throw error;
  }
}

/**
 * Adds every path that a commit in `range` added. A merge counts only what none of its parents
 * held (`combined`), because each parent's own paths were added by a commit before it.
 */
async function addPathsOf(root: string, range: string, paths: Set<string>): Promise<void> {
  const output = await residentGit(root, [
    // A root commit adds files too, whatever the user's settings hide.
    ...["-c", "log.showRoot=true", "log", "--full-history", "--diff-merges=combined"],
    ...["--no-renames", "--diff-filter=A", "--format=", "--name-only", "-z", range, "--"],
  ]);
  for (const path of output.split(/[\0\n]/u)) if (path !== "") paths.add(path);
}

/** The commits to stop at on the way from `from` to `to`, oldest first; the last one is `to`. */
async function stopsBetween(root: string, from: string | null, to: string): Promise<string[]> {
  if (from === to) return [];
  const line = await residentGit(root, [
    ...["rev-list", "--first-parent", "--reverse"],
    from === null ? to : `${from}..${to}`,
  ]);
  const commits = line.split("\n").filter((commit) => commit !== "");
  return commits.filter(
    (_, index) => (index + 1) % COMMITS_PER_READ === 0 || index === commits.length - 1,
  );
}

/** The commit whose history is kept: Lervo's own assembled commit is replaced by the next one. */
async function keptCommit(
  root: string,
  head: string,
  assembledCommit: string | null,
): Promise<string> {
  const of = assembledCommit === null ? head : `${assembledCommit}^`;
  return (await residentGit(root, ["rev-parse", "--verify", `${of}^{commit}`])).trim();
}

/** Keeps what was read up to `commit`; the answer stands without it, so a failure is only named. */
async function keep(
  root: string,
  commit: string,
  paths: Set<string>,
): Promise<Pick<PathHistory, "notKept">> {
  try {
    await writePathHistory(root, { commit, paths });
    return {};
  } catch (error) {
    return { notKept: failureCode(error) };
  }
}

/** Reads the history of `target` from where it was kept, until `until`, and keeps it. */
async function readUpTo(root: string, target: string, until: number): Promise<PathHistory> {
  const kept = await readPathHistory(root);
  const from = kept !== null && (await isAncestor(root, kept.commit, target)) ? kept : null;
  const paths = from?.paths ?? new Set<string>();
  let reached = from?.commit ?? null;
  let end: Pick<PathHistory, "status" | "detail"> = { status: "read" };
  try {
    for (const stop of await stopsBetween(root, reached, target)) {
      if (Date.now() >= until) {
        end = { status: "reading" };
        break;
      }
      await addPathsOf(root, reached === null ? stop : `${reached}..${stop}`, paths);
      reached = stop;
    }
  } catch (error) {
    end = { status: "unavailable", detail: failureCode(error) };
  }
  if (reached === null || reached === from?.commit) return { paths, ...end };
  // A fetch can cut the history while it is read, and a cut one must not be kept for a whole one.
  if (await shallowRepository(root)) return SHALLOW;
  return { paths, ...end, ...(await keep(root, reached, paths)) };
}

/** Which paths the history of `head` ever held, as far as one observation may read it. */
export async function readPathsOfHistory(input: {
  root: string;
  head: string;
  /** The commit Lervo assembled for a knowledge store view, when `head` stands on one. */
  assembledCommit: string | null;
  readMilliseconds?: number;
}): Promise<PathHistory> {
  const { root, head } = input;
  const until = Date.now() + (input.readMilliseconds ?? HISTORY_READ_MILLISECONDS);
  try {
    if (await shallowRepository(root)) return SHALLOW;
    const target = await keptCommit(root, head, input.assembledCommit);
    const history = await readUpTo(root, target, until);
    if (history.status !== "read" || head === target) return history;
    const paths = new Set(history.paths);
    await addPathsOf(root, `${target}..${head}`, paths);
    return { ...history, paths };
  } catch (error) {
    return { paths: new Set(), status: "unavailable", detail: failureCode(error) };
  }
}

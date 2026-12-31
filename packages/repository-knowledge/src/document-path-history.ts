/**
 * ADR-1152: which paths the history of a commit ever held. What was read is kept, so an observation
 * reads only the commits that came since, and a reading that is cut short goes on where it ended.
 */

import { openPathHistoryStore, type PathHistoryStore } from "./document-path-history-store.js";
import { shallowRepository } from "./document-code-name-history.js";
import { residentGit } from "./document-freshness-resident-git.js";

/** How long one observation reads history; what is left waits for the next one. */
const HISTORY_READ_MILLISECONDS = 60_000;
/** Commits of the main line that one Git call reads, with all that they merged. */
const COMMITS_PER_READ = 200;
const TIMED_OUT = "git_timed_out";

export interface PathsInHistory {
  /** Those of the asked paths that were found so far; each was held, whatever `status` says. */
  held: ReadonlySet<string>;
  /**
   * `read`: an asked path that is not in `held` was never held. `reading`: commits are left to
   * read, or another process moved the kept history meanwhile. `unavailable`: history, or what was kept of it, could not be read. `shallow`: this clone
   * does not hold the whole history.
   */
  status: "read" | "reading" | "unavailable" | "shallow";
  /** The code it failed with, for `unavailable`. */
  detail?: string;
}

type Reading = Pick<PathsInHistory, "status" | "detail">;

/** The code of a failure; its message names folders of this computer, so it is left out. */
function failureCode(error: unknown): string {
  const { killed, code, name } = error as { killed?: unknown; code?: unknown; name?: unknown };
  // A command stopped for its time has no code; one stopped for its output names that.
  if (killed === true && (code ?? null) === null) return TIMED_OUT;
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
 * Every path that a commit in `range` added. A merge counts only what none of its parents held
 * (`combined`), because each parent's own paths were added by a commit before it.
 */
async function pathsAddedIn(root: string, range: string): Promise<string[]> {
  const output = await residentGit(root, [
    // A root commit adds files too, whatever the user's settings hide.
    ...["-c", "log.showRoot=true", "log", "--full-history", "--diff-merges=combined"],
    ...["--no-renames", "--diff-filter=A", "--format=", "--name-only", "-z", range, "--"],
  ]);
  return output.split(/[\0\n]/u).filter((path) => path !== "");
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

/**
 * Reads the history of `target` into the store from where it ends there, until `until`. `reached`
 * is the commit it left the store at.
 */
async function readUpTo(
  root: string,
  store: PathHistoryStore,
  target: string,
  until: number,
): Promise<Reading & { reached: string | null }> {
  const kept = store.readTo();
  let reached = kept !== null && (await isAncestor(root, kept, target)) ? kept : null;
  // What was kept of another history says nothing about this one.
  if (kept !== null && reached === null) store.clear();
  try {
    for (const stop of await stopsBetween(root, reached, target)) {
      if (Date.now() >= until) return { status: "reading", reached };
      const added = await pathsAddedIn(root, reached === null ? stop : `${reached}..${stop}`);
      // A fetch can cut the history while it is read, and a cut one must not be kept for a whole one.
      if (await shallowRepository(root)) return { status: "shallow", reached };
      if (!store.add(reached, stop, added)) return { status: "reading", reached };
      reached = stop;
    }
  } catch (error) {
    return { status: "unavailable", detail: failureCode(error), reached };
  }
  return { status: "read", reached };
}

/** Whether one of `paths` is this file or lies in this folder. */
const amongPaths = (paths: readonly string[], asked: string) =>
  paths.some((path) => path === asked || path.startsWith(`${asked}/`));

/** Which of the asked paths the history of `head` ever held, as far as one observation may read. */
export async function pathsInHistory(input: {
  root: string;
  head: string;
  /** The commit Lervo assembled for a knowledge store view, when `head` stands on one. */
  assembledCommit: string | null;
  /** Files and folders, written as Git writes a path. */
  asked: readonly string[];
  readMilliseconds?: number;
}): Promise<PathsInHistory> {
  const { root, head, asked } = input;
  const until = Date.now() + (input.readMilliseconds ?? HISTORY_READ_MILLISECONDS);
  const inOwn = (own: readonly string[]) => asked.filter((path) => amongPaths(own, path));
  let store: PathHistoryStore | undefined;
  try {
    if (await shallowRepository(root)) return { held: new Set(), status: "shallow" };
    const target = await keptCommit(root, head, input.assembledCommit);
    const own = head === target ? [] : await pathsAddedIn(root, `${target}..${head}`);
    store = openPathHistoryStore(root);
    const { reached, ...reading } = await readUpTo(root, store, target, until);
    const held = store.heldAt(reached, asked);
    const found = new Set([...(held ?? []), ...inOwn(own)]);
    // The kept history moved since, so nothing here says that a path was never held. What kept the
    // reading from its end stands, with its code.
    if (held === null && reading.status === "read") return { held: found, status: "reading" };
    return { held: found, ...reading };
  } catch (error) {
    return { held: new Set(), status: "unavailable", detail: failureCode(error) };
  } finally {
    store?.close();
  }
}

// The pushed-heads marker (ADR-0789, ADR-0795). Lervo's pre-push hook appends one line per branch
// head a push may send, `<commit> <remote ref> <time> <remote>`, to `lervo/pushed` under the
// checkout's Git directory. The hook runs before anything is sent, so a line is only a candidate: a
// turn's end in that checkout claims the marker, keeps a head only when Git's own record of the
// remote says the push reached it, keeps those heads with the record the turn was for, and removes
// the marker once that is written; a marker it could not write or check stays for the next end.
import { lstat, readFile, rm } from "node:fs/promises";
import { dirname } from "node:path";

import type { WorkPushedHead } from "@lervo/repository-knowledge";

import { claimMarkerFiles, gitMarkerPath, markerGone } from "./git-directory-markers.js";
import { DEFAULT_TRACKING_REF } from "./work-landed.js";
import { readFailureLine } from "./work-save-failures.js";
import { GitRunError, runGit } from "./workspace-base-git.js";

/** A marker larger than this is not read; it is removed, and the heads it held are not kept. */
const MAXIMUM_MARKER_BYTES = 64 * 1024;
const MARKER = "pushed";
/**
 * A branch head only, with the hook's UTC time and the remote it was pushed to: a tag or a note
 * names no work that lands. A line from a v3 hook has no remote and was pushed to `origin`.
 */
const LINE =
  /^([a-f0-9]{40,64}) (refs\/heads\/[!-~]{1,239}) (\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ)(?: ([!-~]{1,200}))?$/u;
/** The remote a v3 hook's line was pushed to. */
const LEGACY_REMOTE = "origin";
/** How long one Git read at a turn's end may take before the check is left for the next end. */
const GIT_TIMEOUT_MS = 5_000;

export interface ClaimedPushes {
  /** The heads in the order they were pushed, each once, at its latest push. */
  readonly heads: readonly WorkPushedHead[];
  /** Removes the claimed markers, once what they held is written. */
  release(): Promise<void>;
}

/** A head a marker line names, with the remote it was pushed to. */
export type PushedLine = WorkPushedHead & { readonly remote: string };

/** Whether the push a line names reached its remote, as Git says; null when Git could not tell. */
export type PushReached = (directory: string, line: PushedLine) => Promise<boolean | null>;

/**
 * The branch heads one claimed marker file names, in the order the hook appended them. It rejects
 * when the file is there but could not be read, so the file stays for the next end (pli_9fdc9c26).
 */
async function markerLines(path: string): Promise<(PushedLine & { readonly at: string })[]> {
  const stats = await lstat(path).catch(markerGone);
  if (stats === null || !stats.isFile() || stats.size > MAXIMUM_MARKER_BYTES) return [];
  const text = await readFile(path, "utf8").catch(markerGone);
  return (text ?? "").split("\n").flatMap((line) => {
    const parsed = LINE.exec(line.trim());
    if (parsed === null) return [];
    const [, commit, ref, at, remote = LEGACY_REMOTE] = parsed;
    return [{ commit: commit!, ref: ref!, at: at!, remote }];
  });
}

/**
 * Whether the remote-tracking ref of the pushed branch holds the commit, which Git updates only
 * once the remote accepted the push, so a dry run, a refused push, or a push that failed on the way
 * never counts. The default branch holding it counts too, for a branch deleted after its merge.
 * A commit this checkout no longer has was not pushed from it as far as anyone can tell.
 */
export const gitPushReached: PushReached = async (directory, { commit, ref, remote }) => {
  const tracking = `refs/remotes/${remote}/${ref.slice("refs/heads/".length)}`;
  const contains = ["for-each-ref", "--format=%(refname)", `--contains=${commit}`];
  const holding = await runGit(directory, [...contains, tracking, DEFAULT_TRACKING_REF], {
    timeout: GIT_TIMEOUT_MS,
  }).catch((error: unknown) => error);
  if (typeof holding === "string") return holding.trim() !== "";
  if (!(holding instanceof GitRunError) || holding.code === null) return null;
  const object = ["cat-file", "-e", `${commit}^{commit}`];
  return runGit(directory, object, { timeout: GIT_TIMEOUT_MS }).then(
    () => null,
    (error: unknown) => (error instanceof GitRunError && error.code !== null ? false : null),
  );
};

/** The lines in the order they were written, each head once, at its latest push. */
function latestHeads(lines: readonly PushedLine[]): WorkPushedHead[] {
  return lines
    .filter(
      (line, index) =>
        !lines
          .slice(index + 1)
          .some((later) => later.commit === line.commit && later.ref === line.ref),
    )
    .map(({ commit, ref }) => ({ commit, ref }));
}

/**
 * The heads a hook named under the checkout `directory` is in that reached their remote, claimed;
 * null outside Git. The claimed files read in the order they were claimed, and each in the order
 * the hook appended to it, which is the order of the pushes. When Git cannot say whether a push
 * reached its remote, nothing is kept and nothing is released, so the next end checks it again.
 * It rejects when a claimed file is there but could not be read, and releases nothing then.
 */
export async function claimPushedHeads(
  directory: string,
  reached: PushReached = gitPushReached,
): Promise<ClaimedPushes | null> {
  const marker = await gitMarkerPath(directory, MARKER);
  if (marker === null) return null;
  const files = await claimMarkerFiles(dirname(marker), MARKER);
  const lines: PushedLine[] = [];
  for (const path of files) lines.push(...(await markerLines(path)));
  const key = (line: PushedLine) => `${line.commit} ${line.ref} ${line.remote}`;
  const answers = new Map<string, boolean | null>();
  for (const line of lines)
    if (!answers.has(key(line))) answers.set(key(line), await reached(directory, line));
  if ([...answers.values()].includes(null)) return { heads: [], release: async () => {} };
  const kept = lines.filter((line) => answers.get(key(line)) === true);
  return {
    heads: latestHeads(kept),
    release: async () => {
      await Promise.all(files.map((path) => rm(path, { force: true })));
    },
  };
}

/**
 * The pushed heads of the session's checkout, claimed; null when the session has no checkout Lervo
 * can name. `worktreeOf` finds the checkout and throws when the lookup itself fails, and so does
 * this, so the turn end logs the failure instead of reading no heads (pli_9fdc9c26).
 */
export async function sessionPushes(
  worktreeOf: (sessionId: string) => Promise<string | null>,
  sessionId: string,
  reached: PushReached = gitPushReached,
): Promise<ClaimedPushes | null> {
  const worktree = await worktreeOf(sessionId);
  return worktree === null ? null : claimPushedHeads(worktree, reached);
}

/** A head the hook named for a push, and when that head was first pushed to its branch. */
export interface PushedHead {
  commit: string;
  at: string;
}

/** What a turn pushed to one branch: the newest head, and the other heads before it. */
export interface BranchPushes {
  newest: PushedHead;
  earlier: PushedHead[];
}

/**
 * The heads the hook named for each branch since `since`, read without claiming the marker, so the
 * turn's end still keeps it (ADR-0995). A marker nothing was appended to since then is not opened:
 * one that cannot be read concerns only the turn that pushed.
 */
export async function branchPushesSince(directory: string, since: Date): Promise<BranchPushes[]> {
  const marker = await gitMarkerPath(directory, MARKER);
  const stats = marker === null ? null : await lstat(marker).catch(markerGone);
  // The hook writes whole seconds.
  const from = Math.floor(since.getTime() / 1_000) * 1_000;
  if (marker === null || stats === null || stats.mtimeMs < from) return [];
  const branches = new Map<string, { newest: string; heads: Map<string, PushedHead> }>();
  for (const { commit, ref, remote, at } of await markerLines(marker)) {
    if (Date.parse(at) < from) continue;
    const name = `${remote} ${ref}`;
    const heads = branches.get(name)?.heads ?? new Map<string, PushedHead>();
    // A head pushed again brought its commits the first time.
    if (!heads.has(commit)) heads.set(commit, { commit, at });
    branches.set(name, { newest: commit, heads });
  }
  return [...branches.values()].map(({ newest, heads }) => ({
    newest: heads.get(newest)!,
    earlier: [...heads.values()].filter(({ commit }) => commit !== newest),
  }));
}

/** A turn end whose pushed heads could not be read: the record it was for, its agent, and why. */
export interface TurnPushesUnread {
  readonly itemId: string | null;
  readonly agentId: string;
  /** The digest of the turn's session, or null when it is unknown. */
  readonly session: string | null;
  /** What the worktree lookup or the claim of the marker threw. */
  readonly error: unknown;
}

/** The resident log's line for a turn end whose pushed heads could not be read, with what failed. */
export function turnPushesUnknownLine({
  itemId,
  agentId,
  session,
  error,
}: TurnPushesUnread): string {
  return readFailureLine(
    [
      "work_turn_pushes_unknown",
      `item=${itemId ?? "none"}`,
      `agent=${agentId}`,
      `session=${session ?? "none"}`,
    ].join(" "),
    error,
  );
}

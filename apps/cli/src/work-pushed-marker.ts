// The pushed-heads marker (ADR-0789, ADR-0795). Lervo's pre-push hook appends one line per branch
// head a push may send, `<commit> <remote ref> <time> <remote> <pusher>`, to `lervo/pushed` under
// the checkout's Git directory. The hook runs before anything is sent, so a line is only a
// candidate: a turn's end in that checkout claims the marker, keeps a head only when Git's own
// record of the remote says the push reached it, keeps those heads with the record the turn was
// for, and removes the marker once that is written. A line whose push is still running stays a
// candidate for the next end; a marker it could not write or check stays for the next end whole.
import { lstat, readFile } from "node:fs/promises";
import { dirname } from "node:path";

import type { WorkPushedHead } from "@lervo/repository-knowledge";

import { claimMarkerFiles, gitMarkerPath, releaseClaimedFiles } from "./git-directory-markers.js";
import { DEFAULT_TRACKING_REF } from "./work-landed.js";
import { GitRunError, runGit } from "./workspace-base-git.js";

/** A marker larger than this is not read; it is removed, and the heads it held are not kept. */
const MAXIMUM_MARKER_BYTES = 64 * 1024;
const MARKER = "pushed";
/**
 * A branch head only, with the hook's UTC time, the remote it was pushed to, and the process ID of
 * the `git push` that ran the hook: a tag or a note names no work that lands. A line from a v3 hook
 * has no remote and was pushed to `origin`; a line from a v4 hook names no pusher.
 */
const LINE =
  /^([a-f0-9]{40,64}) (refs\/heads\/[!-~]{1,239}) (\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ)(?: ([!-~]{1,200})(?: ([1-9]\d{0,9}))?)?$/u;
/** The remote a v3 hook's line was pushed to. */
const LEGACY_REMOTE = "origin";
/** How long one Git read at a turn's end may take before the check is left for the next end. */
const GIT_TIMEOUT_MS = 5_000;

export interface ClaimedPushes {
  /** The heads in the order they were pushed, each once, at its latest push. */
  readonly heads: readonly WorkPushedHead[];
  /**
   * The heads Git could not say reached their remote, each once. While any is left, no head is
   * kept and nothing is released, so the next end checks them all again.
   */
  readonly unanswered: readonly WorkPushedHead[];
  /** Removes the claimed markers, once what they held is written, keeping pushes still running. */
  release(): Promise<void>;
}

/** A head a marker line names, with the remote it was pushed to and the push that named it. */
export type PushedLine = WorkPushedHead & {
  readonly remote: string;
  /** The process ID of the `git push` that ran the hook; null on a line from a v4 or v3 hook. */
  readonly pusher: number | null;
};

/** Whether the push a line names reached its remote, as Git says; null when Git could not tell. */
export type PushReached = (directory: string, line: PushedLine) => Promise<boolean | null>;

/** Whether the process a line names as its pusher still runs. */
export type PushRunning = (pusher: number) => boolean;

/**
 * Whether a process with the ID runs, by signal 0, which checks without signalling. A process of
 * another user still runs. An ID the system gave to another process since counts as running too,
 * which keeps the line one end longer than its push, never shorter.
 */
export const pushRunning: PushRunning = (pusher) => {
  try {
    process.kill(pusher, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};

/** A marker line as written, with the head it names. */
interface MarkerLine {
  readonly text: string;
  readonly pushed: PushedLine;
}

/** The branch heads one claimed marker file names, in the order the hook appended them. */
async function markerLines(path: string): Promise<MarkerLine[]> {
  const stats = await lstat(path).catch(() => null);
  if (stats === null || !stats.isFile() || stats.size > MAXIMUM_MARKER_BYTES) return [];
  return (await readFile(path, "utf8").catch(() => "")).split("\n").flatMap((line) => {
    const text = line.trim();
    const parsed = LINE.exec(text);
    if (parsed === null) return [];
    const pushed = {
      commit: parsed[1]!,
      ref: parsed[2]!,
      remote: parsed[4] ?? LEGACY_REMOTE,
      pusher: parsed[5] === undefined ? null : Number(parsed[5]),
    };
    return [{ text, pushed }];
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
 * reached its remote, nothing is kept and nothing is released, so the next end checks it again,
 * and the heads it could not check are named. A line whose pusher still ran before Git was asked
 * may be a push still on its way: when Git does not yet see it, release keeps it for the next end.
 */
export async function claimPushedHeads(
  directory: string,
  reached: PushReached = gitPushReached,
  running: PushRunning = pushRunning,
): Promise<ClaimedPushes | null> {
  const marker = await gitMarkerPath(directory, MARKER);
  if (marker === null) return null;
  const files = await claimMarkerFiles(dirname(marker), MARKER);
  const lines: MarkerLine[] = [];
  for (const path of files) lines.push(...(await markerLines(path)));
  // Asked before Git: a push that ends after this has either reached Git's record or failed.
  const live = lines.map(({ pushed }) => pushed.pusher !== null && running(pushed.pusher));
  const key = ({ commit, ref, remote }: PushedLine) => `${commit} ${ref} ${remote}`;
  const answers = new Map<string, boolean | null>();
  for (const { pushed } of lines)
    if (!answers.has(key(pushed))) answers.set(key(pushed), await reached(directory, pushed));
  const answered = (value: boolean | null) =>
    lines.filter(({ pushed }) => answers.get(key(pushed)) === value).map(({ pushed }) => pushed);
  const unanswered = latestHeads(answered(null));
  if (unanswered.length > 0) return { heads: [], unanswered, release: async () => {} };
  const kept = lines.filter(
    ({ pushed }, index) => live[index] === true && answers.get(key(pushed)) === false,
  );
  return {
    heads: latestHeads(answered(true)),
    unanswered: [],
    release: async () =>
      releaseClaimedFiles(
        dirname(marker),
        MARKER,
        files,
        kept.map(({ text }) => text),
      ),
  };
}

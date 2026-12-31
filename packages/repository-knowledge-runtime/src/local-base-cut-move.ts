// ADR-1158: Git that is cut while it moves the base branch leaves files of the new commit under the
// old one. The next cycle ends that same move first. This clears the two things that would stop Git
// there: the index lock of the Git that was cut, and the one file it had not written to its end.
import { lstat, readFile, rm } from "node:fs/promises";
import { resolve } from "node:path";

import { GIT_TIMEOUT_MS, LocalBaseGitError, localBaseGit } from "./local-base-git.js";
import type { LocalBaseBegunMove, LocalBaseMoveObstacle } from "./local-base-record.js";
import { comparedChanges, holdsOther } from "./local-base-same-content.js";

/** How long after a move began its Git has surely ended, also when the host did not stop it. */
const CUT_LOCK_REST_MS = 600_000;
const REGULAR_FILE_MODES: ReadonlySet<string> = new Set(["100644", "100755"]);

const missing = (error: unknown): null => {
  if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
  throw error;
};

/**
 * The files at the paths from `from` to `to`, by identity, size, and times. Two readings are equal
 * when nothing was written, removed, or put there in between.
 */
export async function moveFileMarks(root: string, from: string, to: string): Promise<string> {
  const args = ["diff-tree", "-r", "--name-only", "-z", "--no-renames", from, to];
  const paths = (await localBaseGit(root, args)).split("\0").filter((path) => path !== "");
  const marks: string[] = [];
  for (const path of paths) {
    marks.push(
      await lstat(resolve(root, path), { bigint: true }).then(
        ({ ino, mode, size, mtimeNs, ctimeNs }) => [ino, mode, size, mtimeNs, ctimeNs].join(" "),
        (error: NodeJS.ErrnoException) => {
          // Nothing is at the path. Any other failure leaves open what Git did there.
          if (error.code === "ENOENT" || error.code === "ENOTDIR") return "absent";
          throw error;
        },
      ),
    );
  }
  return marks.join("\n");
}

/** Whether `mtimeMs` is a time at which the Git of `begun` may have written. */
function writtenByMove(begun: LocalBaseBegunMove, mtimeMs: number): boolean {
  const began = Date.parse(begun.at);
  return mtimeMs >= began && mtimeMs <= began + GIT_TIMEOUT_MS;
}

/**
 * Removes the index lock that the Git of `begun` left. A lock last written outside the time that Git
 * may run is another program's and stays. `waits` while that Git may still be running.
 */
async function clearCutLock(
  root: string,
  begun: LocalBaseBegunMove,
  at: string,
): Promise<"clear" | "waits"> {
  const lock = resolve(
    root,
    (await localBaseGit(root, ["rev-parse", "--git-path", "index.lock"])).trim(),
  );
  const found = await lstat(lock).catch(missing);
  if (found === null) return "clear";
  if (!writtenByMove(begun, found.mtimeMs)) return "clear";
  if (Date.parse(at) < Date.parse(begun.at) + CUT_LOCK_REST_MS) return "waits";
  await rm(lock, { force: true });
  return "clear";
}

/**
 * Removes the file Git was writing when it was cut: the only path of the move that holds neither
 * side's content, and holds just the beginning of what the move writes there. Git writes one file
 * at a time, so a second such path is an edit, and so is a file last written at another time.
 * Everything the file holds is in the target commit.
 */
async function removeCutFile(
  root: string,
  begun: LocalBaseBegunMove,
): Promise<"clear" | "file_too_large"> {
  const { from, to } = begun;
  const other = ((await comparedChanges(root, from, to)) ?? []).filter(holdsOther);
  if (other.length !== 1) return "clear";
  const { change, staged } = other[0]!;
  if (staged !== undefined || !REGULAR_FILE_MODES.has(change.after.mode)) return "clear";
  const path = resolve(root, change.path);
  const found = await lstat(path).catch(missing);
  if (found === null || !found.isFile() || !writtenByMove(begun, found.mtimeMs)) return "clear";
  const whole = await localBaseGit(root, ["cat-file", "--filters", `${to}:${change.path}`], {
    encoding: "latin1",
  }).catch((error: unknown) => {
    if (error instanceof LocalBaseGitError && error.overflowed) return null;
    throw error;
  });
  if (whole === null) return "file_too_large";
  if (found.size < whole.length && whole.startsWith(await readFile(path, "latin1"))) await rm(path);
  return "clear";
}

/**
 * Makes the checkout ready to end `begun`. `waits` when the Git that was cut may still run, and
 * otherwise what is known to stand in the way.
 */
export async function clearCutMove(
  root: string,
  begun: LocalBaseBegunMove,
  at: string,
): Promise<"clear" | "waits" | Exclude<LocalBaseMoveObstacle, "edited">> {
  if ((await clearCutLock(root, begun, at)) === "waits") return "waits";
  const target = await localBaseGit(root, ["cat-file", "-e", `${begun.to}^{commit}`]).catch(
    (error: unknown) => {
      if (error instanceof LocalBaseGitError && error.exitCode !== null) return null;
      throw error;
    },
  );
  return target === null ? "target_missing" : removeCutFile(root, begun);
}

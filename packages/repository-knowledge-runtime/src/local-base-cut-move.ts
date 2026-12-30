// ADR-1158: Git that is cut while it moves the base branch leaves files of the new commit under the
// old one. The next cycle ends that same move first. This clears the two things that would stop Git
// there: the index lock of the Git that was cut, and the one file it had not written to its end.
import { lstat, readFile, rm } from "node:fs/promises";
import { resolve } from "node:path";

import { GIT_TIMEOUT_MS, localBaseGit } from "./local-base-git.js";
import type { LocalBaseBegunMove } from "./local-base-record.js";
import { comparedChanges, holdsOther } from "./local-base-same-content.js";

/** How long after a move began its Git has surely ended, also when the host did not stop it. */
const CUT_LOCK_REST_MS = 600_000;
const REGULAR_FILE_MODES: ReadonlySet<string> = new Set(["100644", "100755"]);

const missing = (error: unknown): null => {
  if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
  throw error;
};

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
  const began = Date.parse(begun.at);
  if (found.mtimeMs < began || found.mtimeMs > began + GIT_TIMEOUT_MS) return "clear";
  if (Date.parse(at) < began + CUT_LOCK_REST_MS) return "waits";
  await rm(lock, { force: true });
  return "clear";
}

/**
 * Removes the file Git was writing when it was cut: the only path of the move that holds neither
 * side's content, and holds just the beginning of what the move writes there. Git writes one file
 * at a time, so a second such path is an edit. Everything the file holds is in the target commit.
 */
async function removeCutFile(root: string, { from, to }: LocalBaseBegunMove): Promise<void> {
  const other = ((await comparedChanges(root, from, to)) ?? []).filter(holdsOther);
  if (other.length !== 1) return;
  const { change, staged } = other[0]!;
  if (staged !== undefined || !REGULAR_FILE_MODES.has(change.after.mode)) return;
  const whole = await localBaseGit(root, ["cat-file", "--filters", `${to}:${change.path}`], {
    encoding: "latin1",
  });
  const path = resolve(root, change.path);
  const found = await lstat(path).catch(missing);
  if (found === null || !found.isFile() || found.size >= whole.length) return;
  if (whole.startsWith(await readFile(path, "latin1"))) await rm(path);
}

/** Makes the checkout ready to end `begun`; `waits` when the Git that was cut may still run. */
export async function clearCutMove(
  root: string,
  begun: LocalBaseBegunMove,
  at: string,
): Promise<"clear" | "waits"> {
  if ((await clearCutLock(root, begun, at)) === "waits") return "waits";
  await removeCutFile(root, begun);
  return "clear";
}

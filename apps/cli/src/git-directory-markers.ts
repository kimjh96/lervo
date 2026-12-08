// Markers a Git hook leaves under a checkout's Git directory for the next Lervo call there to read:
// the failed-open marker (ADR-0687) and the pushed-heads marker (ADR-0789). They live in `lervo/`
// under the Git directory, which is not repository content, and each reader claims a marker by
// renaming it before it reads, so a line a hook appends meanwhile starts a new marker.
import { randomBytes } from "node:crypto";
import { lstat, readdir, readFile, rename } from "node:fs/promises";
import { dirname, isAbsolute, resolve } from "node:path";

/**
 * The Git directory of the checkout `directory` is in, read from its `.git` entry without running
 * Git, since a hook path that runs on every tool call cannot spawn it. A linked worktree's `.git`
 * file names its own Git directory; `lervo/` is not a common path, so it stays there, as
 * `git rev-parse --git-path lervo` names it.
 */
export async function gitDirectory(directory: string): Promise<string | null> {
  for (let current = resolve(directory); ; current = dirname(current)) {
    const entry = resolve(current, ".git");
    const stats = await lstat(entry).catch(() => null);
    if (stats?.isDirectory() === true) return entry;
    if (stats?.isFile() === true) {
      const named = /^gitdir: (.+)$/mu.exec(await readFile(entry, "utf8").catch(() => ""));
      if (named === null) return null;
      const path = named[1]!.trim();
      return isAbsolute(path) ? path : resolve(current, path);
    }
    if (dirname(current) === current) return null;
  }
}

/** `git rev-parse --git-path lervo/<name>` for the checkout `directory` is in. */
export async function gitMarkerPath(directory: string, name: string): Promise<string | null> {
  const git = await gitDirectory(directory);
  return git === null ? null : resolve(git, "lervo", name);
}

/**
 * The marker files named `name` in `directory` to read, each claimed first: the marker itself is
 * renamed to a name of this reader's own, `<name>.<pid>.<16 hex>`. A claimed file a stopped reader
 * left behind is read as it is, before the marker, whose lines it was renamed before.
 */
export async function claimMarkerFiles(directory: string, name: string): Promise<string[]> {
  const pattern = new RegExp(`^${name}\\.\\d+\\.[a-f0-9]{16}$`, "u");
  const names = await readdir(directory).catch(() => [] as string[]);
  const claimed = names
    .filter((found) => pattern.test(found))
    .sort()
    .map((found) => resolve(directory, found));
  if (!names.includes(name)) return claimed;
  const own = resolve(directory, `${name}.${process.pid}.${randomBytes(8).toString("hex")}`);
  const renamed = await rename(resolve(directory, name), own).then(
    () => true,
    () => false,
  );
  return renamed ? [...claimed, own] : claimed;
}

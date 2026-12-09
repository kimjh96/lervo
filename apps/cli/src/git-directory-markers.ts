// Markers a Git hook leaves under a checkout's Git directory for the next Lervo call there to read:
// the failed-open marker (ADR-0687) and the pushed-heads marker (ADR-0789). They live in `lervo/`
// under the Git directory, which is not repository content, and each reader claims a marker by
// renaming it before it reads, so a line a hook appends meanwhile starts a new marker.
import { randomBytes } from "node:crypto";
import { lstat, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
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

/** Digits of a claim's place, milliseconds since the epoch, zero-padded; it reads as a number. */
const CLAIM_PLACE_DIGITS = 13;

/**
 * The marker files named `name` in `directory` to read, in the order they were claimed, each
 * claimed first: the marker itself is renamed to a name of this reader's own,
 * `<name>.<place>.<pid>.<16 hex>`. Its place is the claim time in milliseconds, or one after the
 * newest place a stopped reader left, so a later claim always reads after an earlier one, even in
 * the same second (ADR-0795). Every line a file holds was appended before every line of a file
 * claimed after it, so reading the files in this order reads the lines in the order they were
 * written. A claim from before places, `<name>.<pid>.<16 hex>`, reads first, by the time it was
 * last appended to, which is before every line of a later claim.
 */
export async function claimMarkerFiles(directory: string, name: string): Promise<string[]> {
  const pattern = new RegExp(
    `^${name}\\.(?:(\\d{${CLAIM_PLACE_DIGITS},15})\\.)?\\d+\\.[a-f0-9]{16}$`,
    "u",
  );
  const names = await readdir(directory).catch(() => [] as string[]);
  const left = await Promise.all(
    names.flatMap((found) => {
      const matched = pattern.exec(found);
      if (matched === null) return [];
      const place = matched[1] === undefined ? null : Number(matched[1]);
      const path = resolve(directory, found);
      return [
        lstat(path).then(
          (stats) => ({ path, place, appended: stats.mtimeMs }),
          () => ({ path, place, appended: 0 }),
        ),
      ];
    }),
  );
  left.sort(
    (first, second) =>
      Number(first.place !== null) - Number(second.place !== null) ||
      (first.place ?? first.appended) - (second.place ?? second.appended) ||
      first.path.localeCompare(second.path),
  );
  const claimed = left.map(({ path }) => path);
  if (!names.includes(name)) return claimed;
  const newest = left.at(-1)?.place ?? null;
  const place = Math.max(Date.now(), newest === null ? 0 : newest + 1);
  const own = resolve(
    directory,
    `${name}.${String(place).padStart(CLAIM_PLACE_DIGITS, "0")}.${process.pid}.${randomBytes(8).toString("hex")}`,
  );
  const renamed = await rename(resolve(directory, name), own).then(
    () => true,
    () => false,
  );
  return renamed ? [...claimed, own] : claimed;
}

/** The place a claim file's name holds, or null for a claim from before places. */
function placeOf(path: string): number | null {
  const matched = new RegExp(`\\.(\\d{${CLAIM_PLACE_DIGITS},15})\\.\\d+\\.[a-f0-9]{16}$`, "u").exec(
    path,
  );
  return matched === null ? null : Number(matched[1]);
}

/**
 * Removes the `claimed` files of the marker `name` in `directory`, first leaving `kept`, lines of
 * theirs still to be read, in a claim of their own at the newest place among them. A marker claimed
 * later takes a later place, so the next reader reads the kept lines before every line appended
 * since, in the order they were written. The kept file is renamed into place whole, so no reader
 * sees part of it. When it cannot be written, nothing is removed and every line is read again.
 */
export async function releaseClaimedFiles(
  directory: string,
  name: string,
  claimed: readonly string[],
  kept: readonly string[],
): Promise<void> {
  if (kept.length > 0) {
    const places = claimed.map(placeOf).filter((place) => place !== null);
    const place = places.length === 0 ? Date.now() : Math.max(...places);
    const hex = randomBytes(8).toString("hex");
    const writing = resolve(directory, `${name}.keeping.${hex}`);
    await writeFile(writing, `${kept.join("\n")}\n`, { flag: "wx" });
    await rename(
      writing,
      resolve(
        directory,
        `${name}.${String(place).padStart(CLAIM_PLACE_DIGITS, "0")}.${process.pid}.${hex}`,
      ),
    ).catch(async (error: unknown) => {
      await rm(writing, { force: true });
      throw error;
    });
  }
  await Promise.all(claimed.map((path) => rm(path, { force: true })));
}

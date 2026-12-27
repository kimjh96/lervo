// Which code uses a file under `scripts/quality/`, so a rerun can follow a check `main` changed to
// the tests that read it instead of to every unit that depends on the whole directory (ADR-1035).
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { basename, resolve } from "node:path";

/** Test files and their helpers: they run or serve only their own unit's tests. */
const TEST_CODE = /(?:^|\/)test\/|\.test\.[cm]?[jt]sx?$/u;
const CODE = /\.(?:[cm]?[jt]sx?|sh)$/u;

/** A line that is only a comment, in JavaScript or shell: naming a file there does not use it. */
const COMMENT_LINE = /^[ \t]*(?:\/\/|\/\*|\*(?=[\s/]|$)|#(?!!|[\w$])).*$/gmu;

/** A file name with its extension, as code writes it. */
const FILE_NAME = /[\w.-]*\.\w+/gu;

/** Room for the list of every tracked path; Node's default output limit of 1 MiB is too small. */
const TRACKED_PATHS_LIMIT_BYTES = 64 * 1024 * 1024;

/** Whether `path` is a test file or a file under a `test/` folder. */
export function testCode(path) {
  return TEST_CODE.test(path);
}

/**
 * The tracked code files under `apps/`, `packages/` and `scripts/` and at the repository root that
 * name each file, by file name, in an import, a command or a joined path. File names are matched
 * instead of resolved specifiers, so a path a caller builds from parts still counts, a removed file
 * still finds its users, and a chance match errs toward more tests. JSON is left out: it names files
 * as data and runs none of them.
 */
export function readFileUsers(repositoryRoot) {
  const tracked = execFileSync(
    "git",
    ["ls-files", "-z", "--", "apps", "packages", "scripts", ":(glob)*"],
    { cwd: repositoryRoot, encoding: "utf8", maxBuffer: TRACKED_PATHS_LIMIT_BYTES },
  ).split("\0");
  const users = new Map();
  for (const path of tracked) {
    const absolute = resolve(repositoryRoot, path);
    if (!CODE.test(path) || !existsSync(absolute)) continue;
    const code = readFileSync(absolute, "utf8").replaceAll(COMMENT_LINE, "");
    for (const name of new Set(code.match(FILE_NAME)))
      if (name !== basename(path)) users.set(name, [...(users.get(name) ?? []), path]);
  }
  return users;
}

/** The files that name `path`, from `readFileUsers`. */
export function usersOf(path, fileUsers) {
  return fileUsers.get(basename(path)) ?? [];
}

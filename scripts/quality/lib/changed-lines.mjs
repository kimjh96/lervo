// The source lines a branch changed, as the checkout holds them now (ADR-1090).
import { execFile as execFileCallback } from "node:child_process";
import { promisify } from "node:util";

const execFile = promisify(execFileCallback);
const MAX_GIT_BYTES = 256 * 1024 * 1024;
const SOURCE = ["*.ts", "*.tsx", "*.mjs"];
const NOT_PRODUCT = /(?:^|\/)(?:test|tests|dist|fixtures)\/|\.test\.|\.d\.ts$/u;
const HUNK = /^@@ -\S+ \+(\d+)(?:,(\d+))? @@/u;

export const isTestFile = (path) => /\.test\.(?:ts|tsx|mjs)$/u.test(path);

export function gitIn(root) {
  return async (...args) =>
    (await execFile("git", ["-C", root, ...args], { maxBuffer: MAX_GIT_BYTES })).stdout;
}

/** The changed lines of each file of a `git diff -U0`, by path. */
export function linesOfDiff(diff) {
  const changed = new Map();
  let lines;
  let inHunk = 0;
  for (const line of diff.split("\n")) {
    if (inHunk > 0 && /^[+-]/u.test(line)) {
      inHunk -= 1;
      continue;
    }
    if (line.startsWith("+++ b/")) {
      lines = new Set();
      changed.set(line.slice("+++ b/".length), lines);
      continue;
    }
    const hunk = HUNK.exec(line);
    if (hunk === null) continue;
    const from = Number(hunk[1]);
    const count = Number(hunk[2] ?? 1);
    for (let index = 0; index < count; index += 1) lines?.add(from + index);
    inHunk = count + Number(/^@@ -\d+(?:,(\d+))?/u.exec(line)?.[1] ?? 1);
  }
  return changed;
}

/**
 * What the checkout changed since it left `base`: product files with their changed lines, changed
 * test files, and source files Git does not hold yet, whose lines no diff names.
 */
export async function changedSince(git, base) {
  const start = (await git("merge-base", base, "HEAD")).trim();
  const diff = await git(
    ...["-c", "core.quotePath=false", "diff", "-U0", "--no-color", "--no-ext-diff"],
    ...["--no-renames", "--src-prefix=a/", "--dst-prefix=b/", start, "--", ...SOURCE],
  );
  const others = await git("ls-files", "-z", "--others", "--exclude-standard", "--", ...SOURCE);
  const files = [...linesOfDiff(diff)].filter(([, lines]) => lines.size > 0);
  return {
    start,
    product: new Map(files.filter(([path]) => !NOT_PRODUCT.test(path))),
    tests: files.map(([path]) => path).filter(isTestFile),
    notInGit: others.split("\0").filter((path) => path !== ""),
  };
}

/** Where the checkout stands and which files differ, to see that a trial left it alone. */
export async function checkoutState(git) {
  const [head, status] = await Promise.all([
    git("rev-parse", "HEAD"),
    git("--no-optional-locks", "status", "--porcelain=v1", "-z"),
  ]);
  return `${head}${status}`;
}

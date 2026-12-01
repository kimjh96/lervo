// What Lervo may still write on its own once the store holds a repository's knowledge (ADR-0687):
// only files Git neither tracks nor would track, judged by Git's own ignore rules. Lervo's private
// state, and generated projections a repository ignores such as `docs/knowledge/`, stay writable,
// so a fresh clone rebuilds them; a file Git tracks is repository bytes and is only proposed.
import { spawn } from "node:child_process";

/** The paths `git check-ignore` reports ignored, or `null` when the check could not run. */
function ignoredPaths(
  repositoryRoot: string,
  paths: readonly string[],
): Promise<Set<string> | null> {
  return new Promise((resolvePaths) => {
    const child = spawn("git", ["-C", repositoryRoot, "check-ignore", "-z", "--stdin"], {
      stdio: ["pipe", "pipe", "ignore"],
    });
    const chunks: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.on("error", () => resolvePaths(null));
    child.on("close", (code) => {
      // Exit 1 means no path is ignored; any other failure is a check that did not run.
      if (code !== 0 && code !== 1) return resolvePaths(null);
      resolvePaths(new Set(Buffer.concat(chunks).toString("utf8").split("\0").filter(Boolean)));
    });
    child.stdin.on("error", () => undefined);
    child.stdin.end(`${paths.join("\0")}\0`);
  });
}

/**
 * Whether every path is untracked and ignored in the checkout at `repositoryRoot`. `git
 * check-ignore` consults the index, so a tracked file is never reported ignored, even one that
 * matches an ignore pattern. A check that cannot run answers `false`: Lervo does not guess.
 */
export async function storeAuthorityMayWrite(
  repositoryRoot: string,
  paths: readonly string[],
): Promise<boolean> {
  if (paths.length === 0) return true;
  const ignored = await ignoredPaths(repositoryRoot, paths);
  return ignored !== null && paths.every((path) => ignored.has(path));
}

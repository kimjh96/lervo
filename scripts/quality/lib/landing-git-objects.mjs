/**
 * Fetches those of `commits` that the repository of the `git` port does not have. `run` runs one Git
 * command and throws when it fails. Other drivers fetch in the same repository, so this writes no ref
 * and no FETCH_HEAD.
 */
export function fetchMissing({ git, run, remote = "origin", commits }) {
  const missing = commits.filter(
    (commit) => git(["cat-file", "-e", `${commit}^{commit}`]).status !== 0,
  );
  if (missing.length === 0) return;
  const quiet = ["--quiet", "--no-tags", "--no-write-fetch-head", "--refmap="];
  run("fetch", ...quiet, remote, ...missing);
}

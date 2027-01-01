// A mark in the repository: one ref whose commit holds one JSON file (ADR-0725, decision 2). Whoever
// plans or lands reads it with Git alone, without an API request.

/**
 * A mark is `{ ref, file, parse }`; `parse(text)` answers `null` for text that is not such a mark.
 * Reads the one on `remote`:
 * - `none`: the remote has no such ref;
 * - `read`: `marker` and its `commit`, the one that the next write must replace;
 * - `unreadable`: the fetch failed, or the file is not such a mark.
 */
export function readMarkerRef(git, { ref, file, parse }, remote = "origin") {
  // A checkout without the remote has no marker to read.
  if (git(["remote", "get-url", remote]).status !== 0) return { status: "none" };
  const fetched = git(["fetch", "--quiet", "--no-tags", remote, `+${ref}:${ref}`]);
  if (fetched.status !== 0) {
    if (!/couldn't find remote ref/iu.test(fetched.stderr)) return { status: "unreadable" };
    git(["update-ref", "-d", ref]);
    return { status: "none" };
  }
  const commit = git(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]).stdout.trim();
  const marker = parse(git(["show", `${ref}:${file}`]).stdout);
  return marker === null || commit === ""
    ? { status: "unreadable" }
    : { status: "read", marker, commit };
}

/**
 * Writes `marker` as a commit on `parent` and pushes it over `previous`, the marker commit read
 * before, or none. The lease refuses a marker that another run wrote meanwhile, and so does this, with
 * the error code `rejected`; `unwritable` is the code when Git cannot make the commit.
 */
export function writeMarkerRef(
  git,
  { ref, file },
  { marker, parent, message, previous, unwritable, rejected },
  remote = "origin",
) {
  const blob = git(["hash-object", "-w", "--stdin"], `${JSON.stringify(marker, null, 2)}\n`);
  const tree = git(["mktree"], `100644 blob ${blob.stdout.trim()}\t${file}\n`);
  const commit = git(
    [
      "-c",
      "user.name=github-actions[bot]",
      "-c",
      "user.email=41898282+github-actions[bot]@users.noreply.github.com",
      "commit-tree",
      tree.stdout.trim(),
      "-p",
      parent,
      "-m",
      message,
    ],
    "",
  );
  if ([blob, tree, commit].some(({ status }) => status !== 0)) throw new Error(unwritable);
  const written = commit.stdout.trim();
  const pushed = git([
    "push",
    "--porcelain",
    `--force-with-lease=${ref}:${previous ?? ""}`,
    remote,
    `${written}:${ref}`,
  ]);
  // Two runs that decide the same step in the same second write the same marker commit. Git reports
  // the second push as up to date without checking its lease, so it is a lost race too, unless the
  // lease named that very commit: then the marker was rewritten unchanged.
  const upToDate = /^=\t/mu.test(pushed.stdout);
  if (pushed.status !== 0 || (upToDate && previous !== written)) throw new Error(rejected);
  return written;
}

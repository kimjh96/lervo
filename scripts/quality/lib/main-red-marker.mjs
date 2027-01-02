import { spawnSync } from "node:child_process";

import { MAIN_RED_FILE, MAIN_RED_REF, parseMainRed } from "./main-guard.mjs";

/** The code of a push whose lease named a mark that another run changed meanwhile. */
const REJECTED = "main_guard_marker_push_rejected";
/** Marker writes lease the marker they read; a lost race reads again and decides again. */
const WRITE_ATTEMPTS = 3;

/**
 * Reads and writes `refs/lervo/main-red` (ADR-0725, decision 2) with Git alone: a pull request plan
 * reads it without an API request, and only the main guard writes it.
 */
export function gitPort(cwd) {
  return (args, input) => {
    const result = spawnSync("git", args, {
      cwd,
      input,
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    });
    return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
  };
}

/**
 * The marker on `remote`:
 * - `none`: the remote has no marker, so `main` is not red;
 * - `read`: `marker` and its `commit`, the marker commit the next write must replace;
 * - `unreadable`: the fetch failed or the marker is not one the guard wrote.
 */
export function readMainRed(git, remote = "origin") {
  // A checkout without the remote has no marker to read.
  if (git(["remote", "get-url", remote]).status !== 0) return { status: "none" };
  const fetched = git([
    "fetch",
    "--quiet",
    "--no-tags",
    remote,
    `+${MAIN_RED_REF}:${MAIN_RED_REF}`,
  ]);
  if (fetched.status !== 0) {
    if (!/couldn't find remote ref/iu.test(fetched.stderr)) return { status: "unreadable" };
    git(["update-ref", "-d", MAIN_RED_REF]);
    return { status: "none" };
  }
  const commit = git([
    "rev-parse",
    "--verify",
    "--quiet",
    `${MAIN_RED_REF}^{commit}`,
  ]).stdout.trim();
  const marker = parseMainRed(git(["show", `${MAIN_RED_REF}:${MAIN_RED_FILE}`]).stdout);
  return marker === null || commit === ""
    ? { status: "unreadable" }
    : { status: "read", marker, commit };
}

/** Whether `ancestor` is reachable from `commit`; null when Git cannot tell. */
export function contains(git, ancestor, commit) {
  const { status } = git(["merge-base", "--is-ancestor", ancestor, commit]);
  return status === 0 ? true : status === 1 ? false : null;
}

/**
 * Writes `marker` as a commit on its red commit and pushes it over `previous`, the marker commit
 * read before, or none. The lease refuses a marker another guard run wrote meanwhile.
 */
export function writeMainRed(git, marker, previous, remote = "origin") {
  const blob = git(["hash-object", "-w", "--stdin"], `${JSON.stringify(marker, null, 2)}\n`);
  const tree = git(["mktree"], `100644 blob ${blob.stdout.trim()}\t${MAIN_RED_FILE}\n`);
  const commit = git(
    [
      "-c",
      "user.name=github-actions[bot]",
      "-c",
      "user.email=41898282+github-actions[bot]@users.noreply.github.com",
      "commit-tree",
      tree.stdout.trim(),
      "-p",
      marker.redCommit,
      "-m",
      `main guard: ${marker.redCommit} is red`,
    ],
    "",
  );
  if ([blob, tree, commit].some(({ status }) => status !== 0))
    throw new Error("main_guard_marker_unwritable");
  const written = commit.stdout.trim();
  const pushed = git([
    "push",
    "--porcelain",
    `--force-with-lease=${MAIN_RED_REF}:${previous ?? ""}`,
    remote,
    `${written}:${MAIN_RED_REF}`,
  ]);
  // Two guards that decide the same step in the same second write the same marker commit. Git
  // reports the second push as up to date without checking its lease, so it is a lost race too,
  // unless the lease named that very commit: then the marker was rewritten unchanged.
  const upToDate = /^=\t/mu.test(pushed.stdout);
  if (pushed.status !== 0 || (upToDate && previous !== written)) throw new Error(REJECTED);
  return written;
}

/** Deletes the marker read as `previous`; another run's newer marker is left alone. */
export function deleteMainRed(git, previous, remote = "origin") {
  const pushed = git([
    "push",
    "--quiet",
    `--force-with-lease=${MAIN_RED_REF}:${previous}`,
    remote,
    `:${MAIN_RED_REF}`,
  ]);
  if (pushed.status !== 0) throw new Error(REJECTED);
}

/** Whether `error` of the write number `attempt` is a lost race that may be tried again. */
export const lostMarkerRace = (error, attempt) =>
  error?.message === REJECTED && attempt < WRITE_ATTEMPTS;

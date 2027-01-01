import { spawnSync } from "node:child_process";

import { MAIN_RED_FILE, MAIN_RED_REF, parseMainRed } from "./main-guard.mjs";
import { readMarkerRef, writeMarkerRef } from "./marker-ref.mjs";

/** The code of a push whose lease named a mark that another run changed meanwhile. */
const REJECTED = "main_guard_marker_push_rejected";
/** Marker writes lease the marker they read; a lost race reads again and decides again. */
const WRITE_ATTEMPTS = 3;

const MAIN_RED = { ref: MAIN_RED_REF, file: MAIN_RED_FILE, parse: parseMainRed };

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
 * The marker on `remote`, as `readMarkerRef` answers: with `none`, `main` is not red, and with
 * `unreadable` the marker is not one the guard wrote, or nobody knows.
 */
export const readMainRed = (git, remote) => readMarkerRef(git, MAIN_RED, remote);

/** Whether `ancestor` is reachable from `commit`; null when Git cannot tell. */
export function contains(git, ancestor, commit) {
  const { status } = git(["merge-base", "--is-ancestor", ancestor, commit]);
  return status === 0 ? true : status === 1 ? false : null;
}

/**
 * The test files that failed on a red `main` that `revision` stands on: none when it stands on no red
 * one, and `null` when nobody can tell or no file stands for the failure.
 */
export function failedBelow(git, revision) {
  const red = readMainRed(git);
  if (red.status === "none") return [];
  if (red.status !== "read") return null;
  const onRed = contains(git, red.marker.redCommit, revision);
  if (onRed === false) return [];
  return onRed === null || red.marker.selectFull ? null : red.marker.failedFiles;
}

/**
 * Writes `marker` as a commit on its red commit and pushes it over `previous`, the marker commit
 * read before, or none. The lease refuses a marker another guard run wrote meanwhile.
 */
export const writeMainRed = (git, marker, previous, remote) =>
  writeMarkerRef(
    git,
    MAIN_RED,
    {
      marker,
      parent: marker.redCommit,
      message: `main guard: ${marker.redCommit} is red`,
      previous,
      unwritable: "main_guard_marker_unwritable",
      rejected: REJECTED,
    },
    remote,
  );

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

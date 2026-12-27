// What Git says changed in one checkout since a revision, so a refresh looks at those paths only.
import { existsSync } from "node:fs";
import { lstat, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { execFile } from "@lervo/bounded-process";

import { fileStamp } from "./file-stamp.js";

const execute = promisify(execFile);

/** Private state is never a relation target. */
const PRIVATE_STATE = ".lervo/state/";
const TIMEOUT_MS = 30_000;
const MAXIMUM_OUTPUT_BYTES = 64 * 1024 * 1024;
/** Paths go to Git as arguments, which an operating system bounds at about a megabyte. */
const MAXIMUM_ARGUMENT_BYTES = 256 * 1024;

async function git(root: string, args: readonly string[]): Promise<string> {
  const { stdout } = await execute(
    "git",
    [
      "-C",
      root,
      "--no-optional-locks",
      "--literal-pathspecs",
      "-c",
      "core.quotePath=false",
      ...args,
    ],
    { timeout: TIMEOUT_MS, maxBuffer: MAXIMUM_OUTPUT_BYTES },
  );
  return stdout;
}

const relationPath = (path: string) => path.length > 0 && !path.startsWith(PRIVATE_STATE);

function listedPaths(stdout: string): string[] {
  return [...new Set(stdout.split("\0").filter(relationPath))];
}

const LIST_TRACKED = ["ls-files", "-z", "--cached"];
const LIST = [...LIST_TRACKED, "--others", "--exclude-standard"];

/** Tracked and untracked, not ignored, files; private state is never a relation target. */
export async function repositoryTrackedFiles(root: string): Promise<string[]> {
  return listedPaths(await git(root, LIST));
}

/** The commit a checkout is on, or null when it has none. */
export async function headRevision(root: string): Promise<string | null> {
  try {
    return (await git(root, ["rev-parse", "--verify", "HEAD"])).trim();
  } catch {
    return null;
  }
}

/** Git writes at least one of these, and never in place, when a checkout gets another commit or index. */
const POSITION_FILES = ["index", "HEAD", "logs/HEAD"];

/** The private Git directory of the checkout at `root`: a linked worktree's `.git` file names it. */
async function gitDirectory(root: string): Promise<string> {
  const own = resolve(root, ".git");
  if ((await lstat(own)).isDirectory()) return own;
  const named = /^gitdir: (.+)$/mu.exec(await readFile(own, "utf8"))?.[1];
  if (named === undefined) throw new Error("The checkout's .git file names no Git directory.");
  return resolve(root, named);
}

/**
 * Stamps of the files Git writes when a checkout moves. Equal positions mean that no branch, commit,
 * or index was put there between them, not even one that was taken back.
 */
async function checkoutPosition(root: string): Promise<string> {
  const directory = await gitDirectory(root);
  const stamps = await Promise.all(
    POSITION_FILES.map(async (name) => {
      try {
        return fileStamp(await lstat(resolve(directory, name), { bigint: true }));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return "absent";
        throw error;
      }
    }),
  );
  return stamps.join(" ");
}

/** The commit a checkout is on, and each path whose index entry or file differs from it. */
export interface CheckoutDifference {
  /** Where the checkout was just before Git was asked, for `checkoutMoved`. */
  position: string;
  /** Null when the checkout has no commit. */
  revision: string | null;
  /** Path → whether `repositoryTrackedFiles` lists it. */
  paths: ReadonlyMap<string, boolean>;
}

/** The path starts after this many space-separated fields of a `status --porcelain=v2` line. */
const FIELDS_BEFORE_PATH: Readonly<Record<string, number>> = { "1": 8, u: 10, "?": 1 };

const DELETED_FROM_INDEX = "D";

/**
 * One `git status` names the commit and the differences together. Null when `root` is not the top of
 * its checkout, because `status` names paths from there and `ls-files` from `root`. Git compares the
 * bytes of a file its index cannot vouch for, so an edit in the same instant as a checkout is seen.
 */
export async function readCheckoutDifference(root: string): Promise<CheckoutDifference | null> {
  if (!existsSync(resolve(root, ".git"))) return null;
  const position = await checkoutPosition(root);
  const stdout = await git(root, [
    "status",
    "--porcelain=v2",
    "--branch",
    "-z",
    "--untracked-files=all",
    "--no-renames",
    "--ignore-submodules=dirty",
  ]);
  let revision: string | null = null;
  const paths = new Map<string, boolean>();
  for (const line of stdout.split("\0")) {
    const fields = line.split(" ");
    if (fields[0] === "#" && fields[1] === "branch.oid")
      revision = /^[0-9a-f]+$/u.test(fields[2]!) ? fields[2]! : null;
    const before = FIELDS_BEFORE_PATH[fields[0]!];
    if (before === undefined) continue;
    const path = fields.slice(before).join(" ");
    if (!relationPath(path)) continue;
    // A file deleted from the index and still present has two lines; Git names untracked files last.
    paths.set(path, fields[0] !== "1" || !fields[1]!.startsWith(DELETED_FROM_INDEX));
  }
  return { position, revision, paths };
}

/**
 * Whether Git moved the checkout since `checkout` was read. What was read of it meanwhile may then
 * be of another commit, and no later difference has to name those paths.
 */
export async function checkoutMoved(root: string, checkout: CheckoutDifference): Promise<boolean> {
  return (await checkoutPosition(root)) !== checkout.position;
}

/**
 * What `repositoryTrackedFiles` lists, for a checkout whose difference was read just before. Taking
 * the untracked files from there leaves no file that this list has and the difference missed.
 */
export async function readFilesOf(root: string, checkout: CheckoutDifference): Promise<string[]> {
  const files = new Set(listedPaths(await git(root, LIST_TRACKED)));
  for (const [path, listed] of checkout.paths) if (listed) files.add(path);
  return [...files];
}

/**
 * Every path that differs between two commits → whether the later one has it. Null when Git cannot
 * compare them, such as after the earlier one was pruned.
 */
export async function readCommittedDifference(
  root: string,
  from: string,
  to: string,
): Promise<Map<string, boolean> | null> {
  if (from === to) return new Map();
  let stdout: string;
  try {
    stdout = await git(root, ["diff-tree", "-r", "-z", "--name-status", "--no-renames", from, to]);
  } catch {
    return null;
  }
  const fields = stdout.split("\0");
  const paths = new Map<string, boolean>();
  for (let index = 0; index + 1 < fields.length; index += 2)
    if (relationPath(fields[index + 1]!)) paths.set(fields[index + 1]!, fields[index] !== "D");
  return paths;
}

/**
 * Which of `paths` `repositoryTrackedFiles` lists, or null when they are too many to name. They are
 * paths the checkout's difference does not name, so none is an untracked file to list, and one that
 * is there only for this moment is not taken for one.
 */
export async function readListedPaths(
  root: string,
  paths: readonly string[],
): Promise<Set<string> | null> {
  if (paths.length === 0) return new Set();
  if (Buffer.byteLength(paths.join("\0")) > MAXIMUM_ARGUMENT_BYTES) return null;
  return new Set(listedPaths(await git(root, [...LIST_TRACKED, "--", ...paths])));
}

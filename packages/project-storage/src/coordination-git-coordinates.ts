import { lstat, realpath } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { execFile } from "@lervo/bounded-process";

import {
  checkoutInputs,
  discoveryEnvironment,
  effectiveDiscovery,
  type CheckoutInputs,
  type GitDiscovery,
} from "./coordination-git-checkout-inputs.js";
import { repositoryMarker } from "./coordination-git-marker.js";
import { ProjectStorageError } from "./types.js";

export type { GitDiscovery } from "./coordination-git-checkout-inputs.js";

const execute = promisify(execFile);
const MAXIMUM_REMEMBERED_REPOSITORIES = 64;

export interface GitCoordinates {
  topLevel: string;
  gitDirectory: string;
  commonDirectory: string;
}

export interface GitCoordinatesOptions {
  /** How Git finds the repository; `environment` unless given. */
  discovery?: GitDiscovery;
  /** How long one Git process may run before it is stopped, which leaves Git without an answer. */
  timeoutMs?: number;
}

interface RememberedGitCoordinates {
  coordinates: GitCoordinates;
  inputs: string;
}

/**
 * Every workforce read and every served hook resolves these coordinates, and each Git process
 * forks the whole resident. The answer for a plain checkout or a linked worktree depends only on
 * its observed inputs, so it is reused while they are unchanged; unowned checkouts always ask Git.
 * Keyed by discovery and root.
 */
const remembered = new Map<string, RememberedGitCoordinates>();

function invalid(message: string, cause?: unknown): never {
  throw new ProjectStorageError(
    "coordination_home_invalid",
    message,
    cause === undefined ? undefined : { cause },
  );
}

/** Why which repository a checkout is in is unknown, and what to do. */
const UNANSWERED_MESSAGES = {
  filesShowOne: (root: string, marker: string) =>
    `Git did not say which repository ${root} belongs to, and ${marker} shows one. Run git status there, and try again once it answers.`,
  filesUnread: (root: string) =>
    `Git did not say which repository ${root} belongs to, and its files could not be read. Try again once both can be.`,
  namedByVariable: (root: string) =>
    `Git did not say which repository ${root} belongs to, and a Git variable of this process names one. Correct or remove it, and try again.`,
} as const;

const unanswered = (message: string, cause: unknown) =>
  new ProjectStorageError("coordination_git_unanswered", message, { cause });

/** Git's coordinates of `root`, or why it gave none. */
async function observeGit(
  root: string,
  discovery: GitDiscovery,
  timeoutMs: number | undefined,
): Promise<GitCoordinates | { readonly failure: unknown }> {
  try {
    const arguments_ = [
      "-C",
      root,
      "rev-parse",
      "--path-format=absolute",
      "--show-toplevel",
      "--git-dir",
      "--git-common-dir",
    ];
    const { stdout } = await execute("git", arguments_, {
      encoding: "utf8",
      maxBuffer: 16_384,
      env: discoveryEnvironment(discovery),
      ...(timeoutMs === undefined ? {} : { timeout: timeoutMs }),
    });
    const values = stdout.trim().split(/\r?\n/u);
    if (
      values.length !== 3 ||
      values.some((value) => value.trim().length === 0 || value.includes("\0"))
    )
      invalid("Git returned an invalid repository coordinate.");
    const [topLevel, gitDirectory, commonDirectory] = values.map((value) => resolve(value.trim()));
    return { topLevel: topLevel!, gitDirectory: gitDirectory!, commonDirectory: commonDirectory! };
  } catch (error) {
    if (error instanceof ProjectStorageError) throw error;
    if (
      typeof (error as { stdout?: unknown }).stdout === "string" &&
      (error as { stdout: string }).stdout.trim().length > 0
    )
      invalid("Git returned incomplete repository coordinates.", error);
    return { failure: error };
  }
}

/**
 * Restores a Lervo project's main checkout that Git reads as bare: its `.git` directory holds an
 * index and its work tree holds the project manifest, yet `core.bare` is true, so Git refuses its
 * work tree and the coordination home would fall back to an empty registry of its own. A Git
 * command whose environment still pointed at the repository, such as `git init` in a test a
 * commit hook ran, sets it (axli, 2026-11-28). Lervo sets it back and says so, since a checkout
 * with files and an index is never meant to be bare; the change is one reversible config value.
 */
async function restoreBareCheckout(root: string): Promise<boolean> {
  const gitDirectory = resolve(root, ".git");
  try {
    const [gitInfo, index, manifest] = await Promise.all([
      lstat(gitDirectory),
      lstat(resolve(gitDirectory, "index")),
      lstat(resolve(root, ".lervo", "project.yaml")),
    ]);
    if (!gitInfo.isDirectory() || gitInfo.isSymbolicLink() || !index.isFile() || !manifest.isFile())
      return false;
    const environment = Object.fromEntries(
      Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")),
    );
    const bare = await execute("git", ["--git-dir", gitDirectory, "config", "--get", "core.bare"], {
      encoding: "utf8",
      env: environment,
    }).then(
      ({ stdout }) => stdout.trim() === "true",
      () => false,
    );
    if (!bare) return false;
    await execute("git", ["--git-dir", gitDirectory, "config", "core.bare", "false"], {
      env: environment,
    });
    process.stderr.write(
      `Lervo restored ${root} as a work tree: Git's core.bare was true in its checkout.\n`,
    );
    return true;
  } catch {
    return false;
  }
}

/** Whether Git never started or was stopped, so it said nothing; one that ended with a code did. */
function saidNothing(failure: unknown): boolean {
  const { code, killed, signal } = (failure ?? {}) as {
    code?: unknown;
    killed?: boolean;
    signal?: string | null;
  };
  return typeof code === "string" || killed === true || typeof signal === "string";
}

/**
 * What the checkout's own files settle when Git said nothing, or null. The inputs hold only what Git
 * would read and accept, so a linked worktree without a configuration of its own needs no Git to say
 * where it belongs. A Git that did answer, and refused, is not overruled.
 */
function settledByFiles(inputs: CheckoutInputs | null, error: unknown): GitCoordinates | null {
  if (inputs === null || inputs.topLevel === null) return null;
  if (!(error instanceof ProjectStorageError) || !saidNothing(error.cause)) return null;
  const { topLevel, gitDirectory, commonDirectory } = inputs;
  return { topLevel, gitDirectory, commonDirectory };
}

/** Whether Git named the directories the inputs lead to, so the inputs are the ones it read. */
async function namesInputs(
  coordinates: GitCoordinates,
  inputs: { gitDirectory: string; commonDirectory: string },
): Promise<boolean> {
  const [gitDirectory, commonDirectory] = await Promise.all(
    [coordinates.gitDirectory, coordinates.commonDirectory].map((path) =>
      realpath(path).catch(() => null),
    ),
  );
  return gitDirectory === inputs.gitDirectory && commonDirectory === inputs.commonDirectory;
}

/**
 * The coordinates Git gave, or null outside Git. When Git gave none, the checkout's files say whether
 * there is a repository: where they show one, or a variable names one, the answer is unknown and
 * this throws. Taken for "outside Git", it would open a second, empty coordination home beside the
 * repository's own.
 */
async function answeredCoordinates(
  root: string,
  discovery: GitDiscovery,
  timeoutMs: number | undefined,
): Promise<GitCoordinates | null> {
  let answer = await observeGit(root, discovery, timeoutMs);
  // A project checkout Git reads as bare is restored, not taken for a checkout outside Git.
  if ("failure" in answer && (await restoreBareCheckout(root)))
    answer = await observeGit(root, discovery, timeoutMs);
  if (!("failure" in answer)) return answer;
  const { failure } = answer;
  if (discovery === "environment")
    throw unanswered(UNANSWERED_MESSAGES.namedByVariable(root), failure);
  const marker = await repositoryMarker(root).catch((error: unknown) => {
    throw unanswered(UNANSWERED_MESSAGES.filesUnread(root), new AggregateError([failure, error]));
  });
  if (marker !== null) throw unanswered(UNANSWERED_MESSAGES.filesShowOne(root, marker), failure);
  return null;
}

/**
 * Git's coordinates of the checkout at `root`, or null outside Git. A warm call for a plain
 * checkout or a linked worktree whose inputs did not change spawns no Git.
 */
export async function gitCoordinates(
  root: string,
  options: GitCoordinatesOptions = {},
): Promise<GitCoordinates | null> {
  const discovery = effectiveDiscovery(options.discovery ?? "environment");
  const name = `${discovery}\n${root}`;
  const inputs = await checkoutInputs(root, discovery);
  const prior = remembered.get(name);
  if (inputs !== null && prior?.inputs === inputs.key) return { ...prior.coordinates };
  remembered.delete(name);
  let coordinates: GitCoordinates | null;
  try {
    coordinates = await answeredCoordinates(root, discovery, options.timeoutMs);
  } catch (error) {
    const settled = settledByFiles(inputs, error);
    if (settled === null) throw error;
    // Not remembered, so that the next call asks Git again.
    return settled;
  }
  if (
    inputs === null ||
    coordinates === null ||
    (await checkoutInputs(root, discovery))?.key !== inputs.key ||
    !(await namesInputs(coordinates, inputs))
  )
    return coordinates;
  if (remembered.size >= MAXIMUM_REMEMBERED_REPOSITORIES)
    remembered.delete(remembered.keys().next().value!);
  remembered.set(name, { coordinates: { ...coordinates }, inputs: inputs.key });
  return coordinates;
}

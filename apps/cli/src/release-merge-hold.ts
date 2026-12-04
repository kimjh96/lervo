// ADR-0712, decision 5: whether a merged CLI release still lacks its tag, read from local Git alone
// so it costs no GitHub request. This is ADR-0686's first signal, the markers the release tooling
// writes (ADR-0221): the release bot's newest `chore(cli): prepare release` commit on the fetched
// base that no `v*` release tag contains. A test pins the markers to scripts/release.
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execute = promisify(execFile);

/** The preparation commit both release paths write, by subject and author. */
export const RELEASE_PREPARATION_SUBJECT = "chore(cli): prepare release";
export const RELEASE_PREPARATION_AUTHOR = "lervo-release[bot]";
/** The workflows that prepare and tag a CLI release; a base without them holds no merge. */
export const RELEASE_WORKFLOWS = [
  ".github/workflows/release-preparation.yml",
  ".github/workflows/release-pull-request.yml",
] as const;
/** The CLI release tags. */
const RELEASE_TAGS = "refs/tags/v*";
/** Preparation commits read from the base, newest first, to find one whose subject is exact. */
const PREPARATION_LOOKBACK = 8;
/** Release tags compared, newest version first. */
const COMPARED_TAGS = 16;
const COMMIT = /^[0-9a-f]{40,64}$/u;

/**
 * - `clear`: no merged release waits for its tag, so the merge may proceed.
 * - `release_in_flight`: the base carries a preparation no release tag contains yet.
 * - `release_unreadable`: a Git read failed, so whether a release waits is unknown.
 */
export type ReleaseMergeHold = "clear" | "release_in_flight" | "release_unreadable";

/** The remote and base the signal reads. */
export interface ReleaseHoldTarget {
  readonly remote: string;
  readonly baseBranch: string;
}

class ReleaseHoldGitError extends Error {
  constructor(
    readonly exitCode: number | null,
    options?: ErrorOptions,
  ) {
    super("Release hold Git read failed.", options);
  }
}

async function git(root: string, args: string[]): Promise<string> {
  try {
    const { stdout } = await execute("git", ["-C", root, ...args], {
      maxBuffer: 4 * 1024 * 1024,
      timeout: 10_000,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    });
    return stdout;
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    throw new ReleaseHoldGitError(typeof code === "number" ? code : null, { cause: error });
  }
}

const tracking = (target: ReleaseHoldTarget) =>
  `refs/remotes/${target.remote}/${target.baseBranch}`;

/** Exit 128 means the fetched base lacks the path, or there is no fetched base at all. */
async function releaseTooling(root: string, target: ReleaseHoldTarget): Promise<boolean> {
  for (const path of RELEASE_WORKFLOWS) {
    const present = await git(root, ["cat-file", "-e", `${tracking(target)}:${path}`]).then(
      () => true,
      (error: unknown) => {
        if (error instanceof ReleaseHoldGitError && error.exitCode === 128) return false;
        throw error;
      },
    );
    if (present) return true;
  }
  return false;
}

/** The newest preparation on the fetched base; author and subject must match exactly. */
async function newestPreparation(root: string, target: ReleaseHoldTarget): Promise<string | null> {
  const output = await git(root, [
    "log",
    `--max-count=${PREPARATION_LOOKBACK}`,
    "--fixed-strings",
    `--author=${RELEASE_PREPARATION_AUTHOR}`,
    `--grep=${RELEASE_PREPARATION_SUBJECT}`,
    "--format=%H%x00%an%x00%s",
    tracking(target),
    "--",
  ]);
  for (const line of output.split("\n")) {
    const [sha, author, subject] = line.split("\0");
    if (
      sha !== undefined &&
      COMMIT.test(sha) &&
      author === RELEASE_PREPARATION_AUTHOR &&
      subject === RELEASE_PREPARATION_SUBJECT
    )
      return sha;
  }
  return null;
}

/** The commits of the remote's newest release tags; an annotated tag counts by its commit. */
async function releaseTagCommits(root: string, target: ReleaseHoldTarget): Promise<string[]> {
  const output = await git(root, [
    "ls-remote",
    "--tags",
    "--sort=-v:refname",
    target.remote,
    RELEASE_TAGS,
  ]);
  const order: string[] = [];
  const commits = new Map<string, string>();
  for (const line of output.split("\n")) {
    const [sha, ref] = line.split("\t");
    if (sha === undefined || ref === undefined || !COMMIT.test(sha)) continue;
    const peeled = ref.endsWith("^{}");
    const name = peeled ? ref.slice(0, -3) : ref;
    if (!commits.has(name)) order.push(name);
    if (peeled || !commits.has(name)) commits.set(name, sha);
  }
  return order.slice(0, COMPARED_TAGS).map((name) => commits.get(name)!);
}

/** Git exits 1 when `ancestor` is not one; a tag commit missing locally is not on the base. */
async function contains(root: string, ancestor: string, commit: string): Promise<boolean> {
  return git(root, ["merge-base", "--is-ancestor", ancestor, commit]).then(
    () => true,
    (error: unknown) => {
      if (error instanceof ReleaseHoldGitError && (error.exitCode === 1 || error.exitCode === 128))
        return false;
      throw error;
    },
  );
}

/**
 * Whether an agent's `gh pr merge` must wait for a merged release's tag. Only a base that carries
 * the release workflows is read. An open release pull request holds nothing, since a merge no
 * longer restarts or blocks a release (ADR-0712). Any other Git failure reads as unreadable.
 */
export async function readReleaseMergeHold(input: {
  root: string;
  target: ReleaseHoldTarget;
}): Promise<ReleaseMergeHold> {
  try {
    if (!(await releaseTooling(input.root, input.target))) return "clear";
    const preparation = await newestPreparation(input.root, input.target);
    if (preparation === null) return "clear";
    for (const tagged of await releaseTagCommits(input.root, input.target))
      if (await contains(input.root, preparation, tagged)) return "clear";
    return "release_in_flight";
  } catch (error) {
    if (error instanceof ReleaseHoldGitError) return "release_unreadable";
    throw error;
  }
}

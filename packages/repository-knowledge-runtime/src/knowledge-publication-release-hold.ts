import {
  KnowledgePublicationForgeError,
  type KnowledgePublicationForge,
} from "./knowledge-publication-forge.js";
import { InvalidResponse } from "./knowledge-publication-github-cli.js";
import { git, KnowledgePublicationGitError, tracking } from "./knowledge-publication-git.js";
import type { KnowledgePublicationSettings } from "./knowledge-publication-settings.js";

/*
 * ADR-0686: whether a CLI release is in flight on the publication's base, read from the repository
 * itself so every host answers the same. These are the markers the release tooling writes
 * (ADR-0221, ADR-0615); a test pins them to scripts/release and the release workflows. A
 * repository that never uses them reads `clear`.
 */

/** The candidate branch `reconcile-release-candidate.sh` opens into the base. */
export const RELEASE_CANDIDATE_BRANCH = "lervo/release-cli";
/** The label that makes `release-pull-request.yml` prepare a release in a pull request. */
export const RELEASE_PULL_REQUEST_LABEL = "release";
/** The preparation commit both release paths write, by subject and author. */
export const RELEASE_PREPARATION_SUBJECT = "chore(cli): prepare release";
export const RELEASE_PREPARATION_AUTHOR = "lervo-release[bot]";
/** The workflows behind the candidate branch and the label; signals 2 and 3 need one on the base. */
export const RELEASE_WORKFLOWS = [
  ".github/workflows/release-preparation.yml",
  ".github/workflows/release-pull-request.yml",
] as const;
/** The CLI release tags; the tag plan tags the prepared base head `v<version>`. */
const RELEASE_TAGS = "refs/tags/v*";
/** Preparation commits read from the base, newest first, to find one whose subject is exact. */
const PREPARATION_LOOKBACK = 8;
/** Release tags compared, newest version first; a release tags its own preparation's descendant. */
const COMPARED_TAGS = 16;

/**
 * - `clear`: no release is in flight, so the merge may proceed.
 * - `release_in_flight`: a release pull request is open into the base, or the base carries a
 *   preparation commit that no release tag contains yet. A merge then moves the base and
 *   supersedes the release's preparation.
 * - `release_unreadable`: a Git read, or a forge read without a failure class, failed. The merge
 *   waits as if a release were in flight, because a merge cannot be undone and a later cycle reads
 *   the signal again. A classified forge failure or any other error fails the publication instead.
 */
export type KnowledgePublicationReleaseHold = "clear" | "release_in_flight" | "release_unreadable";

/** The remote and base the signals read; publication settings and an agent's merge both carry them. */
type ReleaseHoldTarget = Pick<KnowledgePublicationSettings, "remote" | "baseBranch">;

const COMMIT = /^[0-9a-f]{40,64}$/u;

/**
 * The newest preparation commit on the fetched base, or null when the base has none. Author and
 * subject must match exactly; `git log` only narrows the candidates.
 */
async function newestPreparation(
  root: string,
  settings: ReleaseHoldTarget,
): Promise<string | null> {
  const output = await git(
    root,
    [
      "log",
      `--max-count=${PREPARATION_LOOKBACK}`,
      "--fixed-strings",
      `--author=${RELEASE_PREPARATION_AUTHOR}`,
      `--grep=${RELEASE_PREPARATION_SUBJECT}`,
      "--format=%H%x00%an%x00%s",
      tracking(settings, settings.baseBranch),
      "--",
    ],
    "inspect",
  );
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

/**
 * The commits of the remote's newest release tags, newest version first. An annotated tag counts
 * by the commit it points to.
 */
async function releaseTagCommits(root: string, settings: ReleaseHoldTarget): Promise<string[]> {
  const output = await git(
    root,
    ["ls-remote", "--tags", "--sort=-v:refname", settings.remote, RELEASE_TAGS],
    "inspect",
  );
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
  return git(root, ["merge-base", "--is-ancestor", ancestor, commit], "inspect").then(
    () => true,
    (error: unknown) => {
      if (error instanceof KnowledgePublicationGitError && error.exitCode === 1) return false;
      if (error instanceof KnowledgePublicationGitError && error.exitCode === 128) return false;
      throw error;
    },
  );
}

async function untaggedPreparation(root: string, settings: ReleaseHoldTarget): Promise<boolean> {
  const preparation = await newestPreparation(root, settings);
  if (preparation === null) return false;
  for (const tagged of await releaseTagCommits(root, settings))
    if (await contains(root, preparation, tagged)) return false;
  return true;
}

/**
 * Whether the fetched base carries the release workflows that open a release candidate or prepare
 * a labeled pull request. Without them no such pull request means a release, so GitHub is not asked.
 * The check reads the fetched base, never the working tree. Git exits 128 for a path the commit
 * lacks; signal 1 has just read that same ref, so 128 means the workflow is absent.
 */
async function releaseTooling(root: string, settings: ReleaseHoldTarget): Promise<boolean> {
  for (const path of RELEASE_WORKFLOWS) {
    const present = await git(
      root,
      ["cat-file", "-e", `${tracking(settings, settings.baseBranch)}:${path}`],
      "inspect",
    ).then(
      () => true,
      (error: unknown) => {
        if (error instanceof KnowledgePublicationGitError && error.exitCode === 128) return false;
        throw error;
      },
    );
    if (present) return true;
  }
  return false;
}

/** Forge failures without a class of their own; a classified one keeps its class and remedy. */
const UNCLASSIFIED_FORGE_FAILURES: ReadonlySet<string> = new Set(["unknown", "invalid_response"]);

/**
 * A signal that could not be read: a Git failure, an invalid forge response, or a forge failure
 * without a class. A classified forge failure, such as `auth` or `rate_limited`, fails the
 * publication with its class, so the existing backoff and credential notice apply. Any other error
 * is a defect and fails the publication too.
 */
function unreadable(error: unknown): boolean {
  return (
    error instanceof KnowledgePublicationGitError ||
    error instanceof InvalidResponse ||
    (error instanceof KnowledgePublicationForgeError &&
      UNCLASSIFIED_FORGE_FAILURES.has(error.failureClass))
  );
}

/**
 * ADR-0686: reads the release signals of the fetched base. The local Git signals are read first,
 * so an untagged preparation, or a repository without the release workflows, asks GitHub nothing.
 */
export async function readKnowledgePublicationReleaseHold(input: {
  root: string;
  settings: KnowledgePublicationSettings;
  forge: Pick<KnowledgePublicationForge, "findPullRequest" | "labeledPullRequests">;
}): Promise<KnowledgePublicationReleaseHold> {
  const base = input.settings.baseBranch;
  try {
    if (await untaggedPreparation(input.root, input.settings)) return "release_in_flight";
    if (!(await releaseTooling(input.root, input.settings))) return "clear";
    if ((await input.forge.findPullRequest({ head: RELEASE_CANDIDATE_BRANCH, base })) !== null)
      return "release_in_flight";
    const labeled = await input.forge.labeledPullRequests({
      base,
      label: RELEASE_PULL_REQUEST_LABEL,
    });
    return labeled.length > 0 ? "release_in_flight" : "clear";
  } catch (error) {
    if (unreadable(error)) return "release_unreadable";
    throw error;
  }
}

/**
 * ADR-0712: a CLI release in flight as an agent's `gh pr merge` reads it, with the open release pull
 * requests whose own merge is the release. Only a base that carries the release workflows is read,
 * so a repository without them, or without a fetched base, asks nothing and holds no merge. An
 * untagged preparation on the base names no pull request: until its tag, no merge into the base
 * runs. Both pull request signals are read, so a merge that names either kind can be told apart.
 */
export interface ReleaseMergeHold {
  readonly hold: KnowledgePublicationReleaseHold;
  readonly releasePullRequests: readonly number[];
}

export async function readReleaseMergeHold(input: {
  root: string;
  target: ReleaseHoldTarget;
  forge: Pick<KnowledgePublicationForge, "findPullRequest" | "labeledPullRequests">;
}): Promise<ReleaseMergeHold> {
  const base = input.target.baseBranch;
  try {
    if (!(await releaseTooling(input.root, input.target)))
      return { hold: "clear", releasePullRequests: [] };
    if (await untaggedPreparation(input.root, input.target))
      return { hold: "release_in_flight", releasePullRequests: [] };
    const candidate = await input.forge.findPullRequest({ head: RELEASE_CANDIDATE_BRANCH, base });
    const labeled = await input.forge.labeledPullRequests({
      base,
      label: RELEASE_PULL_REQUEST_LABEL,
    });
    const releasePullRequests = [...(candidate === null ? [] : [candidate.number]), ...labeled];
    return {
      hold: releasePullRequests.length > 0 ? "release_in_flight" : "clear",
      releasePullRequests,
    };
  } catch (error) {
    if (unreadable(error)) return { hold: "release_unreadable", releasePullRequests: [] };
    throw error;
  }
}

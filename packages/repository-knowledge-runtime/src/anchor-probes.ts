import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";

import {
  AnchorProbeError,
  type AnchorProbes,
  type PlanLedger,
  type PullRequestCiSummary,
  type PullRequestNow,
} from "@lervo/repository-knowledge";

import { ghRunner, type Runner } from "./knowledge-publication-github-cli.js";

/**
 * The live state the anchor check reads (Lervo ADE rooms, "Turns that waited, and anchors that
 * moved"): pull requests through `gh`, tags through `git`, plan items from the plan ledger, and
 * files in the repository's checkout. Each probe says when it cannot answer, and why, so the
 * check never reports an anchor as current that it did not see.
 */
export interface AnchorProbeOptions {
  readonly repositoryRoot: string;
  readonly readPlanLedger: () => PlanLedger;
  /** Runs `gh`; by default with the owner's login-shell PATH, as publication runs it. */
  readonly gh?: Runner;
  /** Runs `git` in the repository. */
  readonly git?: Runner;
}

const REPOSITORY = /^[\w.-]+\/[\w.-]+$/u;
const TAG_NAME = /^[\w.-]{1,128}$/u;
const COMMIT = /^[0-9a-f]{7,40}$/iu;

export function createAnchorProbes(options: AnchorProbeOptions): AnchorProbes {
  const root = options.repositoryRoot;
  const gh = options.gh ?? ghRunner(root, "gh");
  const git = options.git ?? gitRunner(root);
  // GitHub answers 404 for a repository the login cannot read, as for a pull request that does
  // not exist. A repository that read once is not asked again in this process.
  const readableRepositories = new Set<string>();
  const readable = async (repository: string): Promise<void> => {
    if (readableRepositories.has(repository)) return;
    const answer = await forgeRequest(() =>
      gh(["api", `repos/${repository}`, "--jq", ".full_name"]),
    );
    if (answer === null) throw new AnchorProbeError("forge_unavailable");
    readableRepositories.add(repository);
  };
  return {
    pullRequest: async (repository, number, commit) => {
      if (!REPOSITORY.test(repository) || !Number.isSafeInteger(number) || number < 1) return null;
      // `pulls/N` answers 404 for an issue number, so one request tells both. A 404 names nothing
      // only once the repository itself reads.
      const pull = await forgeRequest(() => gh(["api", `repos/${repository}/pulls/${number}`]));
      if (pull === null) {
        await readable(repository);
        return null;
      }
      const read = pullRequestOf(pull);
      const named = commit !== undefined && COMMIT.test(commit) ? commit.toLowerCase() : undefined;
      // The checks and the branch comparison are independent, so they run at once, within the
      // probe's limit.
      const [ci, commitOnBranch] = await Promise.all([
        read.state === "open" ? checksOf(gh, repository, named ?? read.head) : undefined,
        commit === undefined
          ? null
          : named === undefined || read.head.startsWith(named)
            ? true
            : onBranch(gh, repository, commit, read.head),
      ]);
      // A commit the forge does not know, as after a force-push, has a null summary.
      return { ...read, commitOnBranch, ...(ci === undefined ? {} : { ci }) };
    },
    planItems: async (prefix) =>
      [...options.readPlanLedger().items.values()].filter((item) => item.itemId.startsWith(prefix)),
    tag: async (name) => {
      if (!TAG_NAME.test(name)) return null;
      // The remote's tags, not the checkout's, which may not have fetched a new one yet.
      // An exact pattern alone prints only the tag object; the `^{}` pattern adds the commit an
      // annotated tag points at.
      const listed = await git([
        "ls-remote",
        "--tags",
        "origin",
        `refs/tags/${name}`,
        `refs/tags/${name}^{}`,
      ]);
      return tagCommit(listed, name);
    },
    fileSha256: async (path) => {
      const absolute = resolve(root, path);
      const inside = relative(root, absolute);
      if (inside === "" || inside.startsWith("..") || isAbsolute(inside))
        throw new Error(`The path ${path} is outside the repository.`);
      const bytes = await readFile(absolute).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
        throw error;
      });
      return bytes === null ? null : createHash("sha256").update(bytes).digest("hex");
    },
  };
}

/** A pull request from the REST answer, which is GitHub's own shape. */
function pullRequestOf(text: string): Omit<PullRequestNow, "commitOnBranch"> {
  const pull = JSON.parse(text) as {
    state?: string;
    merged?: boolean;
    merged_at?: string | null;
    head?: { sha?: string };
    merge_commit_sha?: string | null;
  };
  const head = pull.head?.sha;
  if (typeof head !== "string")
    throw new Error("The forge answered a pull request without a head.");
  const merged = pull.merged === true || typeof pull.merged_at === "string";
  const state = merged ? "merged" : pull.state === "open" ? "open" : "closed";
  return {
    state,
    head: head.toLowerCase(),
    ...(merged && typeof pull.merge_commit_sha === "string"
      ? { mergeCommit: pull.merge_commit_sha.toLowerCase() }
      : {}),
  };
}

/** Check suites read per commit; a commit with more is never counted as finished. */
const CHECK_SUITES_READ = 50;
/**
 * A commit's checks as the summary reads them: the status-check rollup, and the check suites,
 * since a suite queued for a workflow that has not created its runs yet is not in the rollup.
 */
export const ROLLUP_FIELDS =
  "oid statusCheckRollup { state contexts { totalCount } } " +
  `checkSuites(first: ${CHECK_SUITES_READ}) { totalCount nodes { status } }`;
const CHECKS_QUERY = `query($owner: String!, $name: String!, $commit: String!) {
  repository(owner: $owner, name: $name) {
    object(expression: $commit) {
      ... on Commit { ${ROLLUP_FIELDS} }
    }
  }
}`;

/**
 * One commit's checks in one request: GitHub's rollup counts check runs and commit statuses
 * together, and its state is pending while a check run has not completed or a status is
 * `PENDING` or `EXPECTED`. Null when the checks could not be read, such as for a commit a
 * force-push removed.
 */
async function checksOf(
  gh: Runner,
  repository: string,
  commit: string,
): Promise<PullRequestCiSummary | null> {
  const [owner, name] = repository.split("/") as [string, string];
  const answer = await forgeRequest(() =>
    gh([
      "api",
      "graphql",
      "-f",
      `query=${CHECKS_QUERY}`,
      "-f",
      `owner=${owner}`,
      "-f",
      `name=${name}`,
      "-f",
      `commit=${commit}`,
    ]),
  );
  return answer === null ? null : ciOf(answer);
}

/** Whether the named commit is on the branch: the head is ahead of it or the same. */
async function onBranch(
  gh: Runner,
  repository: string,
  commit: string,
  head: string,
): Promise<boolean> {
  const compared = await forgeRequest(() =>
    gh(["api", `repos/${repository}/compare/${commit}...${head}`, "--jq", ".status"]),
  );
  // A 404 means the commit is gone from the repository, as after a force-push and a cleanup:
  // it is not on the branch.
  const status = compared?.trim();
  return status === "ahead" || status === "identical";
}

/** The summary from the rollup answer; null when the forge does not know the commit. */
function ciOf(text: string): PullRequestCiSummary | null {
  const answer = JSON.parse(text) as {
    data?: { repository?: { object?: RollupCommit | null } | null };
  };
  const commit = answer.data?.repository?.object;
  return commit == null ? null : ciOfCommit(commit);
}

/** A commit as GitHub's GraphQL answers it with its status-check rollup. */
export interface RollupCommit {
  oid?: string;
  statusCheckRollup?: { state?: string; contexts?: { totalCount?: number } } | null;
  checkSuites?: { totalCount?: number; nodes?: { status?: string }[] } | null;
}

/** One commit's check summary; a commit with no rollup has no checks yet. */
export function ciOfCommit(commit: RollupCommit): PullRequestCiSummary | null {
  if (typeof commit.oid !== "string") return null;
  const rollup = commit.statusCheckRollup ?? null;
  const checkCount = rollup?.contexts?.totalCount ?? 0;
  const suites = commit.checkSuites?.nodes ?? [];
  // A suite queued, requested, or in progress has runs still to come, which a fast check that
  // already finished does not speak for; a commit with more suites than were read is not judged.
  const suitesCompleted =
    (commit.checkSuites?.totalCount ?? 0) <= suites.length &&
    suites.every((suite) => suite.status === "COMPLETED");
  // `EXPECTED` is a required status nothing has reported yet; it has not finished either.
  const allCompleted =
    checkCount > 0 &&
    rollup?.state !== "PENDING" &&
    rollup?.state !== "EXPECTED" &&
    suitesCompleted;
  return {
    headSha: commit.oid.toLowerCase(),
    checkCount,
    allCompleted,
    conclusion: !allCompleted ? null : rollup?.state === "SUCCESS" ? "success" : "failure",
  };
}

/** The commit a tag points at, from `git ls-remote`: the peeled line of an annotated tag first. */
export function tagCommit(listed: string, name: string): string | null {
  let direct: string | null = null;
  for (const line of listed.split("\n")) {
    const [sha, ref] = line.trim().split(/\s+/u);
    if (sha === undefined || ref === undefined) continue;
    if (ref === `refs/tags/${name}^{}`) return sha.toLowerCase();
    if (ref === `refs/tags/${name}`) direct = sha.toLowerCase();
  }
  return direct;
}

/**
 * Runs one forge request: its answer, null when GitHub says the thing does not exist, or the
 * reason it could not answer. A missing `gh` or a missing login is `forge_unavailable`, which
 * the caller reports once; anything else that failed is `forge_unreachable`.
 */
export async function forgeRequest(request: () => Promise<string>): Promise<string | null> {
  try {
    return await request();
  } catch (error) {
    const failure = error as NodeJS.ErrnoException & { stderr?: string };
    const stderr = failure.stderr ?? "";
    if (/HTTP 404|Not Found/iu.test(stderr)) return null;
    throw new AnchorProbeError(forgeFailure(failure.code, stderr), { cause: error });
  }
}

function forgeFailure(code: string | undefined, stderr: string): AnchorProbeError["reason"] {
  if (code === "ENOENT") return "forge_unavailable";
  if (/rate limit|HTTP 429/iu.test(stderr)) return "forge_unreachable";
  if (/gh auth login|not logged in|authentication|HTTP 401|HTTP 403/iu.test(stderr))
    return "forge_unavailable";
  return "forge_unreachable";
}

function gitRunner(root: string): Runner {
  return (args) =>
    new Promise((resolveRun, reject) => {
      execFile(
        "git",
        args,
        {
          cwd: root,
          timeout: 10_000,
          maxBuffer: 1024 * 1024,
          // A remote that asks for credentials fails at once instead of waiting on a prompt.
          env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
        },
        (error, stdout, stderr) => {
          if (error !== null) reject(Object.assign(error, { stderr }));
          else resolveRun(stdout);
        },
      );
    });
}

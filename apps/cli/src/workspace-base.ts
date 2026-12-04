// Where a new hosted workspace starts (Lervo ADE sessions, "The workspace's base"): the fetched
// upstream tip of the default branch. ADR-0704: GitHub's main is the one integration point, so a
// new branch carries none of the resident's unpublished commits; its own publication carries them.
// The owner's branch never moves here.
import { runGit } from "./workspace-base-git.js";

/** How long a fetch may take before the workspace starts from the local tip instead. */
const FETCH_TIMEOUT_MS = 20_000;

/** The remote branch a local branch follows, such as `main` on `origin`. */
export interface Upstream {
  readonly remote: string;
  /** The branch's name on the remote, without `refs/heads/`. */
  readonly branch: string;
}

/** The remote-tracking ref an upstream is fetched into. */
export const trackingRef = (upstream: Upstream) =>
  `refs/remotes/${upstream.remote}/${upstream.branch}`;

/** Why a workspace starts without something; see `WorkspaceBase.notice`. */
export const WORKSPACE_BASE_NOTICES = ["base_unresolved", "no_upstream", "fetch_failed"] as const;
export type WorkspaceBaseNotice = (typeof WORKSPACE_BASE_NOTICES)[number];

/**
 * The commit a workspace branched from and why (Lervo ADE sessions, "The workspace's base"):
 * identifiers and ref names only. Records written before ADR-0704 also list the knowledge commits
 * a start replayed (`replayed`, `skipped`, `carried`), which nothing reads.
 */
export interface HostedWorkspaceBase {
  commit: string;
  source: "upstream" | "local";
  upstream: string | null;
  /** Why the workspace started without something. */
  notice: WorkspaceBaseNotice | null;
}

/** The repository's default branch, and where its local tip and upstream are. */
export interface DefaultBranch {
  readonly branch: string;
  /**
   * The ref of the local tip: `refs/heads/<branch>`, or the remote-tracking ref when the branch
   * exists only on the remote, as after `git clone -b <other>`.
   */
  readonly ref: string;
  /** The branch's upstream, or null when it follows none. */
  readonly upstream: Upstream | null;
}

/** Where a workspace starts, and why. */
export interface WorkspaceBase {
  /** The commit the workspace branch is created at. */
  readonly commit: string;
  /** `upstream` after a fetch, `local` otherwise. */
  readonly source: "upstream" | "local";
  /** The upstream, such as `origin/main`, or null without one. */
  readonly upstream: string | null;
  /**
   * Why the workspace starts without something. `base_unresolved` starts from the caller's
   * fallback commit; `no_upstream` and `fetch_failed` start from the local tip.
   */
  readonly notice: WorkspaceBaseNotice | null;
}

/** The Git reads `chooseWorkspaceBase` needs, behind a port so the decision is testable. */
export interface WorkspaceBaseGit {
  /** The default branch; throws when the repository names none. */
  defaultBranch(): Promise<DefaultBranch>;
  commitOf(ref: string): Promise<string>;
  /** Fetches the upstream into its remote-tracking ref; throws when it fails or times out. */
  fetch(upstream: Upstream): Promise<void>;
}

/**
 * Chooses where a new workspace starts: the fetched upstream tip of the default branch. Without a
 * default branch it starts from `fallback`; without an upstream, or when the fetch or reading its
 * tip fails, from the local tip. Each case says why, and credentials are a notice, never a stop.
 */
export async function chooseWorkspaceBase(
  git: WorkspaceBaseGit,
  fallback: string,
): Promise<WorkspaceBase> {
  let branch: DefaultBranch;
  let local: string;
  try {
    branch = await git.defaultBranch();
    local = await git.commitOf(branch.ref);
  } catch {
    return { commit: fallback, source: "local", upstream: null, notice: "base_unresolved" };
  }
  const { upstream } = branch;
  if (upstream === null)
    return { commit: local, source: "local", upstream: null, notice: "no_upstream" };
  const name = `${upstream.remote}/${upstream.branch}`;
  try {
    await git.fetch(upstream);
    const tip = await git.commitOf(trackingRef(upstream));
    return { commit: tip, source: "upstream", upstream: name, notice: null };
  } catch {
    return { commit: local, source: "local", upstream: name, notice: "fetch_failed" };
  }
}

/** The branch's upstream from `branch.<name>.remote` and `.merge`; `.` names a local branch. */
export async function upstreamOf(root: string, branch: string): Promise<Upstream | null> {
  const read = (key: string) =>
    runGit(root, ["config", "--get", `branch.${branch}.${key}`]).catch(() => "");
  const remote = await read("remote");
  const merge = await read("merge");
  if (remote === "" || remote === "." || !merge.startsWith("refs/heads/")) return null;
  return { remote, branch: merge.slice("refs/heads/".length) };
}

const exists = (root: string, ref: string) =>
  runGit(root, ["rev-parse", "--verify", "--quiet", ref]).then(
    () => true,
    () => false,
  );

/**
 * The repository's default branch, never a guess: the default a remote advertises (`origin`
 * first), even when only the remote has it, else a local `main` or `master`. Anything else, such
 * as a feature branch beside an unknown default, names none, and the workspace starts from the
 * checked-out commit instead.
 */
export async function defaultBranchOf(root: string): Promise<DefaultBranch> {
  const remotes = (await runGit(root, ["remote"]).catch(() => ""))
    .split("\n")
    .filter((remote) => remote !== "");
  const ordered = [...new Set([...remotes.filter((name) => name === "origin"), ...remotes])];
  for (const remote of ordered) {
    const head = await runGit(root, [
      "symbolic-ref",
      "--quiet",
      "--short",
      `refs/remotes/${remote}/HEAD`,
    ]).catch(() => "");
    if (!head.startsWith(`${remote}/`)) continue;
    const branch = head.slice(remote.length + 1);
    const advertised: Upstream = { remote, branch };
    if (await exists(root, `refs/heads/${branch}`))
      return {
        branch,
        ref: `refs/heads/${branch}`,
        upstream: (await upstreamOf(root, branch)) ?? advertised,
      };
    if (await exists(root, trackingRef(advertised)))
      return { branch, ref: trackingRef(advertised), upstream: advertised };
  }
  for (const branch of ["main", "master"])
    if (await exists(root, `refs/heads/${branch}`))
      return { branch, ref: `refs/heads/${branch}`, upstream: await upstreamOf(root, branch) };
  throw new Error("The repository names no default branch.");
}

/** The Git reads of `chooseWorkspaceBase` in the repository at `root`. */
export function gitWorkspaceBase(root: string): WorkspaceBaseGit {
  return {
    defaultBranch: () => defaultBranchOf(root),
    commitOf: (ref) => runGit(root, ["rev-parse", "--verify", `${ref}^{commit}`]),
    async fetch(upstream) {
      // An explicit refspec updates only the remote-tracking ref, whatever `remote.*.fetch` says;
      // the local branch stays where it is, and Git starts no maintenance in the owner's checkout.
      await runGit(
        root,
        [
          "-c",
          "maintenance.auto=false",
          "fetch",
          "--quiet",
          "--no-tags",
          "--no-write-fetch-head",
          upstream.remote,
          `+refs/heads/${upstream.branch}:${trackingRef(upstream)}`,
        ],
        { timeout: FETCH_TIMEOUT_MS },
      );
    },
  };
}

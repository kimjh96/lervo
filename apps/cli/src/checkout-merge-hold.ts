// Whether an agent's merge into the checkout's repository must wait, read from local Git after one
// fetch, so it costs no GitHub request and asks no forge (ADR-0700):
// - ADR-0712, decision 5: a merged CLI release has no tag yet;
// - ADR-0725, decision 3: the merge is of a release pull request whose head does not contain the
//   base, or another release pull request is being brought up to date in a merge window.
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { sha256 } from "@lervo/repository-knowledge";

import type { GhPrMergeReleaseHeldReason } from "./gh-pr-merge-release-held.js";
import {
  readReleaseMergeHold,
  RELEASE_TAGS,
  releaseTooling,
  type ReleaseMergeHold,
} from "./release-merge-hold.js";
import {
  gitContains,
  guardRevert,
  openReleaseMergeWindow,
  moveReleaseMergeWindow,
  readReleaseMergeWindows,
  sameRelease,
  type ReleaseMergeKey,
  releasePreparation,
  type ReleaseMergeWindow,
} from "./release-merge-window.js";
import { withinTerminalDeadline } from "./terminal-hook-budget.js";
import type { TerminalKnowledgeCall } from "./terminal-knowledge-trigger.js";

const execute = promisify(execFile);

/** How long reading the signals may take; one that does not answer refuses the merge. */
export const RELEASE_HOLD_BUDGET_MS = 5000;
/** The remote whose base the signals read, as the release tooling pushes to it. */
const REMOTE = "origin";
/** The main guard's red marker (ADR-0725, decision 2). */
const MAIN_RED_REF = "refs/lervo/main-red";
/** Where each merged pull request's head is fetched for reading. */
const HEAD_REFS = "refs/lervo/merge-check";

type MergeCall = Extract<TerminalKnowledgeCall, { kind: "action" }>;

export interface MergeRefusal {
  readonly reason: GhPrMergeReleaseHeldReason;
  readonly pullRequest: number | null;
  /** The release merge window the refusal opened or waits for. */
  readonly window?: ReleaseMergeWindow;
  /** False when the window a `release_pr_behind` refusal opens could not be recorded. */
  readonly windowRecorded?: boolean;
  /** True when the preparation already held merges for three hours, so no window opened. */
  readonly windowCapped?: boolean;
}

/** Who asks, for the window record; it holds the session only as a digest. */
export interface MergeAsker {
  readonly providerSessionId: string;
  readonly agentId: string | null;
}

/**
 * Why merges must wait while a merged release has no tag, with the pull request the first one
 * names, or null when they may run.
 */
export function mergeRefusal(
  merges: readonly MergeCall[],
  hold: ReleaseMergeHold,
): { reason: GhPrMergeReleaseHeldReason; pullRequest: number | null } | null {
  if (merges.length === 0 || hold === "clear") return null;
  return { reason: hold, pullRequest: merges[0]!.pullRequest ?? null };
}

async function gitOutput(directory: string, args: string[]): Promise<string | null> {
  return execute("git", args, { cwd: directory, timeout: 1000 }).then(
    ({ stdout }) => stdout.trim(),
    () => null,
  );
}

/** The base the signals read: the remote's default branch, or `main` when none is set. */
async function remoteBase(directory: string): Promise<string> {
  const name = await gitOutput(directory, [
    "symbolic-ref",
    "--quiet",
    "--short",
    `refs/remotes/${REMOTE}/HEAD`,
  ]);
  return name?.startsWith(`${REMOTE}/`) ? name.slice(REMOTE.length + 1) : "main";
}

/** The merged head's remote ref and the release key it would hold a window under. */
interface MergedHead {
  readonly ref: string | null;
  readonly key: ReleaseMergeKey;
}

/**
 * The remote ref of the head a merge names: its pull request, its branch, or the current one. A
 * merge whose target the command does not tell, such as a GraphQL one, has no ref.
 */
async function mergedHead(directory: string, merge: MergeCall): Promise<MergedHead> {
  const pullRequest = merge.pullRequest ?? null;
  if (merge.targetUnknown === true) return { ref: null, key: { pullRequest, branch: null } };
  if (pullRequest !== null)
    return { ref: `refs/pull/${pullRequest}/head`, key: { pullRequest, branch: null } };
  const branch = merge.branch ?? (await gitOutput(directory, ["symbolic-ref", "--short", "HEAD"]));
  const valid =
    branch === null || branch === ""
      ? null
      : await gitOutput(directory, ["check-ref-format", "--branch", branch]);
  return valid === null
    ? { ref: null, key: { pullRequest, branch: null } }
    : { ref: `refs/heads/${valid}`, key: { pullRequest, branch: valid } };
}

/**
 * A release pull request behind the base opens the window and is refused. A merge whose head
 * cannot be named cannot be judged, so it is refused as unreadable.
 */
async function behindRelease(
  directory: string,
  merges: readonly MergeCall[],
  heads: readonly (string | null)[],
  keys: readonly ReleaseMergeKey[],
  base: string,
  asker: MergeAsker,
  now: Date,
): Promise<MergeRefusal | null> {
  for (const [index, merge] of merges.entries()) {
    const head = heads[index];
    const key = keys[index]!;
    const pullRequest = merge.pullRequest ?? null;
    if (head === null) return { reason: "release_unreadable", pullRequest };
    const preparation = await releasePreparation(directory, base, head!);
    if (preparation === null) continue;
    if (await gitContains(directory, base, head!)) {
      // Up to date: its window, if open, now waits for this preparation to reach the base.
      await moveReleaseMergeWindow(directory, key, preparation, now);
      continue;
    }
    const opened = await openReleaseMergeWindow(
      directory,
      {
        ...key,
        preparation,
        sessionDigest: sha256(asker.providerSessionId),
        agentId: asker.agentId,
      },
      now,
    ).then(
      (window) => ({ window, failed: false }),
      () => ({ window: null, failed: true }),
    );
    if (opened.window !== null)
      return {
        reason: "release_pr_behind",
        pullRequest,
        window: opened.window,
        windowRecorded: true,
      };
    return opened.failed
      ? { reason: "release_pr_behind", pullRequest, windowRecorded: false }
      : { reason: "release_pr_behind", pullRequest, windowCapped: true };
  }
  return null;
}

/**
 * Whether `main` is marked red (ADR-0725, decision 2). A red `main` pauses the window, since the
 * release cannot be brought up to date then, and the guard's revert must be able to merge.
 */
async function mainRed(directory: string, deadline: number): Promise<boolean> {
  return execute(
    "git",
    ["fetch", "--quiet", "--no-tags", REMOTE, `+${MAIN_RED_REF}:${MAIN_RED_REF}`],
    { cwd: directory, timeout: Math.max(1, Math.floor(deadline - performance.now())) },
  ).then(
    () => true,
    (error: { stderr?: string }) => {
      if (/couldn't find remote ref/iu.test(error.stderr ?? "")) return false;
      throw new Error("release_window_git_failed");
    },
  );
}

/**
 * Whether a merge goes into the base, read from Git alone (ADR-0700): GitHub keeps
 * `refs/pull/<number>/merge`, the head merged into its base, whose first parent is the base's tip.
 * A pull request into another branch, such as a stacked one, has a first parent the base does not
 * contain. A merge named by branch, or one whose merge ref cannot be fetched, counts as into the
 * base, so the window holds it.
 */
async function intoBase(
  directory: string,
  merge: MergeCall,
  index: number,
  base: string,
  deadline: number,
): Promise<boolean> {
  if (merge.pullRequest === undefined) return true;
  const ref = `${HEAD_REFS}/merge-${index}`;
  const fetched = await execute(
    "git",
    ["fetch", "--quiet", "--no-tags", REMOTE, `+refs/pull/${merge.pullRequest}/merge:${ref}`],
    { cwd: directory, timeout: Math.max(1, Math.floor(deadline - performance.now())) },
  ).then(
    () => true,
    () => false,
  );
  if (!fetched) return true;
  const parent = await gitOutput(directory, ["rev-parse", "--verify", "--quiet", `${ref}^1`]);
  return parent === null || (await gitContains(directory, parent, base));
}

/**
 * An open window holds every merge into the base until the base contains its preparation, except
 * the release pull request itself, a main guard revert, and a pull request into another branch.
 * A red `main` pauses it. Only a merge the window would hold fetches its merge ref.
 */
async function windowHold(
  directory: string,
  merges: readonly MergeCall[],
  heads: readonly (string | null)[],
  keys: readonly ReleaseMergeKey[],
  target: { base: string; baseBranch: string },
  now: Date,
  deadline: number,
): Promise<MergeRefusal | null> {
  const open: ReleaseMergeWindow[] = [];
  for (const window of await readReleaseMergeWindows(directory, now))
    if (!(await gitContains(directory, window.preparation, target.base))) open.push(window);
  if (open.length === 0 || (await mainRed(directory, deadline))) return null;
  for (const [index, merge] of merges.entries()) {
    const head = heads[index];
    // A release pull request a window waits for is the merge the window makes room for.
    if (open.some((window) => sameRelease(window, keys[index]!))) continue;
    if (head !== null && (await guardRevert(directory, head!))) continue;
    if (!(await intoBase(directory, merge, index, target.base, deadline))) continue;
    return {
      reason: "release_merge_window",
      pullRequest: merge.pullRequest ?? null,
      window: open[0]!,
    };
  }
  return null;
}

/** Fetches into the checkout within the deadline; false when the fetch fails or times out. */
async function fetchRefs(
  directory: string,
  refspecs: string[],
  deadline: number,
): Promise<boolean> {
  return execute("git", ["fetch", "--quiet", "--no-tags", REMOTE, ...refspecs], {
    cwd: directory,
    timeout: Math.max(1, Math.floor(deadline - performance.now())),
  }).then(
    () => true,
    () => false,
  );
}

/**
 * Why the merges into the checkout at `directory` must wait, or null when they may run. The first
 * fetch brings the base and the release tags, so a release merged or tagged since the last fetch
 * is seen. Only a base that carries the release workflows has release pull requests, and only
 * there a second fetch brings each merged head. The fetches and every read share the budget; a
 * fetch or Git read that fails, or a timeout, refuses as unreadable. A checkout without an
 * `origin` holds none.
 */
export async function readCheckoutMergeRefusal(
  directory: string,
  merges: readonly MergeCall[],
  asker: MergeAsker,
  now: Date,
): Promise<MergeRefusal | null> {
  if (merges.length === 0) return null;
  const pullRequest = merges[0]!.pullRequest ?? null;
  const unreadable: MergeRefusal = { reason: "release_unreadable", pullRequest };
  const deadline = performance.now() + RELEASE_HOLD_BUDGET_MS;
  return withinTerminalDeadline(deadline, "release_hold", async () => {
    if ((await gitOutput(directory, ["remote", "get-url", REMOTE])) === null) return null;
    const baseBranch = await remoteBase(directory);
    const base = `refs/remotes/${REMOTE}/${baseBranch}`;
    const target = { remote: REMOTE, baseBranch };
    if (
      !(await fetchRefs(
        directory,
        [`+refs/heads/${baseBranch}:${base}`, `${RELEASE_TAGS}:${RELEASE_TAGS}`],
        deadline,
      ))
    )
      return unreadable;
    const inFlight = mergeRefusal(merges, await readReleaseMergeHold({ root: directory, target }));
    if (inFlight !== null) return inFlight;
    if (!(await releaseTooling(directory, target))) return null;
    const merged = await Promise.all(merges.map((merge) => mergedHead(directory, merge)));
    const named = merged.map(({ ref }) => ref);
    const keys = merged.map(({ key }) => key);
    const heads = named.map((ref, index) => (ref === null ? null : `${HEAD_REFS}/${index}`));
    const refspecs = named.flatMap((ref, index) =>
      ref === null ? [] : [`+${ref}:${heads[index]}`],
    );
    if (refspecs.length > 0 && !(await fetchRefs(directory, refspecs, deadline))) return unreadable;
    return (
      (await behindRelease(directory, merges, heads, keys, base, asker, now)) ??
      (await windowHold(directory, merges, heads, keys, { base, baseBranch }, now, deadline))
    );
  }).catch(() => unreadable);
}

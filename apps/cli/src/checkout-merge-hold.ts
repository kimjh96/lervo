// Whether an agent's merge into the checkout's repository must wait, read from local Git after one
// fetch, so it costs no GitHub request and asks no forge (ADR-0700):
// - ADR-0712, decision 5: a merged CLI release has no tag yet;
// - ADR-0725, decision 3: the merge is of a release pull request whose head does not contain the
//   base, or another release pull request is being brought up to date in a merge window;
// - ADR-0767: except a CLI release pull request whose head its tag already names, which merges
//   behind the base and opens no window.
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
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
  openReleaseMergeWindow,
  moveReleaseMergeWindow,
  readReleaseMergeWindows,
  releasePreparation,
  releaseTagged,
  sameRelease,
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
/**
 * Where one check fetches each merged pull request's head and merge ref for reading. Every check
 * takes its own namespace under it and deletes it when done: all worktrees of a clone share these
 * refs, so two agents' checks writing one name failed with "cannot lock ref" and refused as
 * unreadable, or read the other's pull request (pli_cd1c5b60).
 */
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

/**
 * The remote ref of the head a merge names: its pull request, its branch, or the current one. A
 * merge whose target the command does not tell, such as a GraphQL one, has no ref.
 */
async function mergedHead(directory: string, merge: MergeCall): Promise<string | null> {
  if (merge.targetUnknown === true) return null;
  if (merge.pullRequest !== undefined) return `refs/pull/${merge.pullRequest}/head`;
  const branch = merge.branch ?? (await gitOutput(directory, ["symbolic-ref", "--short", "HEAD"]));
  if (branch === null || branch === "") return null;
  const valid = await gitOutput(directory, ["check-ref-format", "--branch", branch]);
  return valid === null ? null : `refs/heads/${valid}`;
}

/**
 * A release pull request behind the base opens the window and is refused, unless it is a CLI
 * release tagged at its head before it merged (ADR-0767). A merge whose head cannot be named cannot
 * be judged, so it is refused as unreadable.
 */
async function behindRelease(
  directory: string,
  merges: readonly MergeCall[],
  heads: readonly (string | null)[],
  base: string,
  asker: MergeAsker,
  now: Date,
): Promise<MergeRefusal | null> {
  for (const [index, merge] of merges.entries()) {
    const head = heads[index];
    const pullRequest = merge.pullRequest ?? null;
    if (head === null) return { reason: "release_unreadable", pullRequest };
    const preparation = await releasePreparation(directory, base, head!);
    if (preparation === null) continue;
    if (await gitContains(directory, base, head!)) {
      // Up to date: its window, if open, now waits for this preparation to reach the base.
      await moveReleaseMergeWindow(directory, preparation, pullRequest, now);
      continue;
    }
    // Its tag was verified on these exact bytes, so being behind the base changes nothing it ships.
    if (preparation.release === "cli" && (await releaseTagged(directory, head!))) continue;
    const opened = await openReleaseMergeWindow(
      directory,
      {
        release: preparation.release,
        pullRequest,
        preparation: preparation.sha,
        sessionDigest: sha256(asker.providerSessionId),
        agentId: asker.agentId,
      },
      now,
      (recorded) => gitContains(directory, recorded, base),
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
  ref: string,
  base: string,
  deadline: number,
): Promise<boolean> {
  if (merge.pullRequest === undefined) return true;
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
 * An open window holds every merge into the base until the base contains its preparation or, for
 * the CLI, a tag names it, except
 * a merge of that same release, whose head adds a preparation of it under the window's pull
 * request number, refreshed or not, and a pull request into another branch. A red `main` pauses it. Only a merge the window would hold fetches
 * its merge ref.
 */
async function windowHold(
  directory: string,
  merges: readonly MergeCall[],
  heads: readonly (string | null)[],
  base: string,
  now: Date,
  deadline: number,
  refs: string,
): Promise<MergeRefusal | null> {
  const open: ReleaseMergeWindow[] = [];
  for (const window of await readReleaseMergeWindows(directory, now)) {
    if (await gitContains(directory, window.preparation, base)) continue;
    // A CLI release tagged since its window opened no longer needs current main (ADR-0767).
    if (window.release === "cli" && (await releaseTagged(directory, window.preparation))) continue;
    open.push(window);
  }
  if (open.length === 0 || (await mainRed(directory, deadline))) return null;
  for (const [index, merge] of merges.entries()) {
    const head = heads[index];
    const preparation = head === null ? null : await releasePreparation(directory, base, head!);
    const pullRequest = merge.pullRequest ?? null;
    if (
      preparation !== null &&
      open.some((window) => sameRelease(window, preparation, pullRequest))
    )
      continue;
    if (!(await intoBase(directory, merge, `${refs}/merge-${index}`, base, deadline))) continue;
    return {
      reason: "release_merge_window",
      pullRequest: merge.pullRequest ?? null,
      window: open[0]!,
    };
  }
  return null;
}

/**
 * Fetches into the checkout within the deadline; false when the fetch fails or times out. Another
 * worktree's check that fetches the same base at the same moment holds its ref lock, so Git waits
 * up to a second for it (`core.filesRefLockTimeout`). When that fetch moved the ref first, Git
 * refuses with "cannot lock ref ... is at"; one retry within the deadline then reads it.
 */
async function fetchRefs(
  directory: string,
  refspecs: string[],
  deadline: number,
): Promise<boolean> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const failure = await execute(
      "git",
      ["-c", "core.filesRefLockTimeout=1000", "fetch", "--quiet", "--no-tags", REMOTE, ...refspecs],
      { cwd: directory, timeout: Math.max(1, Math.floor(deadline - performance.now())) },
    ).then(
      () => null,
      (error: { stderr?: string }) => error.stderr ?? "",
    );
    if (failure === null) return true;
    if (!/cannot lock ref/iu.test(failure) || performance.now() >= deadline) return false;
  }
  return false;
}

/** Deletes the refs one check fetched; a ref left behind is only an unread name. */
async function deleteRefs(directory: string, refs: string): Promise<void> {
  const names = await gitOutput(directory, ["for-each-ref", "--format=%(refname)", refs]);
  for (const name of names?.split("\n").filter((line) => line !== "") ?? [])
    await gitOutput(directory, ["update-ref", "-d", name]);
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
  const refs = `${HEAD_REFS}/${randomUUID()}`;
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
    const named = await Promise.all(merges.map((merge) => mergedHead(directory, merge)));
    const heads = named.map((ref, index) => (ref === null ? null : `${refs}/head-${index}`));
    const refspecs = named.flatMap((ref, index) =>
      ref === null ? [] : [`+${ref}:${heads[index]}`],
    );
    if (refspecs.length > 0 && !(await fetchRefs(directory, refspecs, deadline))) return unreadable;
    return (
      (await behindRelease(directory, merges, heads, base, asker, now)) ??
      (await windowHold(directory, merges, heads, base, now, deadline, refs))
    );
  })
    .catch(() => unreadable)
    .finally(() => deleteRefs(directory, refs));
}

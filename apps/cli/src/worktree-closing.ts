// How one worktree closes (ADR-0703, ADR-0964): what brings it back is recorded and kept, the files
// Git ignores are carried out, and it is removed, as one step no other process of this host shares.
// When it stays, only what this close did is taken back.
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, rmdir } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";

import { sha256 } from "@lervo/repository-knowledge";

import { CommandFailure } from "./command-error-output.js";
import {
  carriedDirectories,
  recordClosing,
  recordNotClosed,
  type RemovedWorktree,
} from "./conversation-cleanup-report.js";
import { carryFiles, FilesNotCarried } from "./conversation-worktree-carry.js";
import type { HostedPlace } from "./hosted-launch-records.js";
import { withPrivateFileLock } from "./private-file-lock.js";
import { runGit } from "./workspace-base-git.js";
import { stands, worktreeMadeAt } from "./worktree-standing.js";

/** How long a close waits for another one of the same worktree, which may be deleting much. */
const CLOSING_WAIT_MS = 60_000;

export interface WorktreeToClose {
  readonly root: string;
  readonly title: string;
  readonly worktree: string;
  /** What Git ignores in it, carried out before it goes. */
  readonly carry: readonly string[];
  /** The commits only its reflog reaches. */
  readonly commits: readonly string[];
  /** It is inside the conversation's place, which stays, as the conversation does. */
  readonly insidePlace?: true;
}

/**
 * `gone` when another process closed it first, whose record stands. With a `refusal` it was not
 * removed, and everything is back in it, or, when only leftovers stand there, on the record.
 */
export type WorktreeClosed = "removed" | "gone" | { readonly refusal: unknown };

/** Where closes of this host are recorded, and where the files they carry go. */
export interface ClosingPlaces {
  readonly report: string;
  readonly files: string;
}

/** The name a worktree's refs and the directories of its files begin with. */
const nameOf = (worktree: string) =>
  sha256(worktree).slice("sha256:".length, "sha256:".length + 16);

/**
 * Runs one close of the worktree at a time on this host. The locks are 256 empty files at most,
 * shared by the worktrees whose names begin alike.
 */
async function alone<T>(files: string, worktree: string, close: () => Promise<T>): Promise<T> {
  let begun = false;
  const lock = resolve(files, `closing-${nameOf(worktree).slice(0, 2)}`);
  const run = () => {
    begun = true;
    return close();
  };
  return withPrivateFileLock(lock, run, { waitMs: CLOSING_WAIT_MS }).catch((error: unknown) => {
    if (begun) throw error;
    throw new CommandFailure(
      "worktree_closing",
      "Lervo could not begin to close the worktree, because another close did not end in time.",
      { path: worktree, reason: "in_use" },
    );
  });
}

/** A directory for the files of this close alone, so no other close writes over or deletes them. */
async function directoryForFiles(files: string, workspaceId: string, worktree: string) {
  const directory = resolve(files, workspaceId);
  await mkdir(directory, { recursive: true });
  return mkdtemp(resolve(directory, `${nameOf(worktree)}-`));
}

/** The branch the worktree has checked out, or null on a detached `HEAD`. */
const branchOf = (worktree: string) =>
  runGit(worktree, ["symbolic-ref", "--quiet", "--short", "HEAD"]).catch(() => null);

/** Holds the worktree's commit by a ref, and each of `commits` by one beside it. */
async function keepInGit(
  { repositoryRoot, head, headRef, commitRefs = [] }: RemovedWorktree,
  commits: readonly string[],
): Promise<void> {
  await runGit(repositoryRoot, ["update-ref", headRef, head]);
  for (const [index, ref] of commitRefs.entries())
    await runGit(repositoryRoot, ["update-ref", ref, commits[index]!]);
}

/** Lets go of the refs that kept a removed worktree's commits. */
async function forgetRefs({ repositoryRoot, headRef, commitRefs = [] }: RemovedWorktree) {
  for (const ref of [headRef, ...commitRefs])
    await runGit(repositoryRoot, ["update-ref", "-d", ref]).catch(() => undefined);
}

/**
 * Deletes the files carried out of a removed worktree, only from where a close puts them,
 * `<files>/<workspace>/<worktree>-<close>`, whatever the report says.
 */
async function forgetFiles(files: string, worktree: RemovedWorktree): Promise<void> {
  for (const directory of carriedDirectories(worktree)) {
    const parts = relative(files, directory).split(sep);
    if (!isAbsolute(directory) || parts.length !== 2) continue;
    if (parts.some((part) => part === "" || part === "." || part === "..")) continue;
    await rm(directory, { recursive: true, force: true }).catch(() => undefined);
    await forgetIfEmpty(dirname(directory));
  }
}

const forgetIfEmpty = (directory: string) => rmdir(directory).catch(() => undefined);

/** Lets go of what brought removed worktrees back: their refs, and the files carried out of them. */
async function forgetClosed(files: string, worktrees: readonly RemovedWorktree[]): Promise<void> {
  for (const worktree of worktrees) {
    await forgetRefs(worktree);
    await forgetFiles(files, worktree);
  }
}

/** What this close will record: refs and a directory no other close has, of the same path either. */
async function toRecord(
  files: string,
  workspaceId: string,
  madeAt: string,
  { root, worktree, carry, commits }: WorktreeToClose,
): Promise<RemovedWorktree> {
  const head = await runGit(worktree, ["rev-parse", "HEAD"]);
  const headRef = `refs/lervo/closed/${workspaceId}/${nameOf(worktree)}-${randomUUID().slice(0, 8)}`;
  const commitRefs = commits.map((_, index) => `${headRef}-reflog-${index + 1}`);
  const branch = await branchOf(worktree);
  return {
    repositoryRoot: root,
    path: worktree,
    branch,
    head,
    headRef,
    madeAt,
    ...(commitRefs.length === 0 ? {} : { commitRefs }),
    ...(carry.length === 0
      ? {}
      : { lervoFiles: await directoryForFiles(files, workspaceId, worktree) }),
  };
}

async function closeStanding(
  { report, files }: ClosingPlaces,
  { workspaceId, projectId }: HostedPlace,
  closing: WorktreeToClose,
  madeAt: string,
  remove: () => Promise<void>,
): Promise<WorktreeClosed> {
  const { title, worktree, carry, commits, insidePlace } = closing;
  const removed = await toRecord(files, workspaceId, madeAt, closing);
  const { lervoFiles } = removed;
  // Only while it is empty.
  const dropDirectory = async () => {
    if (lervoFiles === undefined) return;
    await forgetIfEmpty(lervoFiles);
    await forgetIfEmpty(dirname(lervoFiles));
  };
  const { written, dropped } = await recordClosing(
    report,
    { workspaceId, projectId, title, ...(insidePlace === true ? { insidePlace } : {}) },
    removed,
    new Date(),
  );
  if (written === "unreadable") {
    await dropDirectory();
    throw new CommandFailure(
      "conversation_not_recorded",
      "Lervo cannot record what it closes, so it closes nothing.",
      { workspaceId },
    );
  }
  // The worktree stays, so nothing says it went. A file that did not go back stays where it went,
  // on the record, and so does what an earlier close left.
  const notClosed = async (broughtBack: boolean) => {
    const returned = broughtBack ? lervoFiles : undefined;
    await recordNotClosed(report, workspaceId, removed, returned, new Date());
    await forgetRefs(removed);
    await dropDirectory();
  };
  const notCarried = (message: string, broughtBack: boolean) =>
    new CommandFailure("worktree_files_not_carried", message, {
      workspaceId,
      path: worktree,
      ...(broughtBack ? {} : { kept: lervoFiles }),
    });
  try {
    await keepInGit(removed, commits);
  } catch (error) {
    await notClosed(true);
    throw error;
  } finally {
    await forgetClosed(files, dropped);
  }
  const carried =
    lervoFiles === undefined
      ? null
      : await carryFiles(worktree, carry, lervoFiles).catch(async (error: unknown) => {
          const broughtBack = error instanceof FilesNotCarried && error.broughtBack;
          await notClosed(broughtBack);
          throw notCarried(
            "Lervo could not move the files Git ignores out of the worktree, so it left the worktree.",
            broughtBack,
          );
        });
  try {
    await remove();
    return "removed";
  } catch (refusal) {
    // Git lets go of a worktree also when it could not delete every file in it. Then only the
    // record brings it back.
    if ((await worktreeMadeAt(worktree)) !== madeAt)
      return (await stands(worktree)) ? { refusal } : "removed";
    const broughtBack = (await carried?.bringBack()) ?? true;
    await notClosed(broughtBack);
    if (!broughtBack)
      throw notCarried(
        "Lervo could not put every file Git ignores back into the worktree, which stays.",
        false,
      );
    return { refusal };
  }
}

/**
 * Closes a worktree by `remove`. Before that, it records what brings the worktree back, keeps its
 * commits in Git for as long, and carries the files at `carry` out of it. Refuses when that cannot
 * be done: `conversation_not_recorded`, `worktree_closing`, or `worktree_files_not_carried`, which
 * names where files are that did not all go back.
 */
export function closeWorktree(
  places: ClosingPlaces,
  launch: HostedPlace,
  closing: WorktreeToClose,
  remove: () => Promise<void>,
): Promise<WorktreeClosed> {
  const { worktree } = closing;
  return alone(places.files, worktree, async () => {
    const madeAt = await worktreeMadeAt(worktree);
    if (madeAt !== null) return closeStanding(places, launch, closing, madeAt, remove);
    if (!(await stands(worktree))) return "gone";
    const message = "The folder is no worktree of a repository any more, so Lervo left it.";
    return { refusal: new CommandFailure("worktree_unregistered", message, { path: worktree }) };
  });
}

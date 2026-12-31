// The finished assignments of closed conversations, moved out of the folder every claim lists.
import { mkdir, readdir, rename, rm, stat } from "node:fs/promises";
import { resolve } from "node:path";

import { syncDirectory } from "@lervo/filesystem-durability";
import { inOneOrder } from "@lervo/name-order-contract";

import { isConversationTaskType } from "./assignment-path-bounds.js";
import {
  ASSIGNMENT_FILE,
  listRawAssignmentStates,
  TERMINAL_ASSIGNMENT_STATUSES,
  WORKFORCE_LOCK_FILE,
  type RawAssignmentState,
} from "./assignment-state.js";
import { acquireLock } from "./workforce-lock.js";
import { state, waitForLock } from "./workforce-state-io.js";
import { listLiveWorkspaces } from "./workspace-store.js";

/** The folder beside `assignments` that keeps an archived assignment's exact file. */
const ARCHIVE_DIRECTORY = "assignments-archived";
/** The most files the folder keeps; the ones that ended longest ago go first. */
const MAXIMUM_ARCHIVED = 2_000;

/**
 * The assignments whose conversation is over: finished, without a lease, needed by no other
 * assignment, and named by no generation that still stands. Closing a conversation ends its
 * assignment before it removes the generation, so one that is half closed is not over.
 */
async function endedAssignments(repositoryRoot: string): Promise<RawAssignmentState[]> {
  const assignments = await listRawAssignmentStates(repositoryRoot);
  const finished = assignments.filter(
    ({ value }) =>
      isConversationTaskType(value.taskType) &&
      TERMINAL_ASSIGNMENT_STATUSES.has(value.status) &&
      value.lease === null,
  );
  if (finished.length === 0) return [];
  const needed = new Set(assignments.flatMap(({ value }) => value.dependencyIds));
  for (const { assignmentId } of await listLiveWorkspaces(repositoryRoot)) needed.add(assignmentId);
  return finished.filter(({ value }) => !needed.has(value.assignmentId));
}

/** The IDs of the assignments whose conversation is over, looked for without the lock. */
export async function overConversationAssignments(repositoryRoot: string): Promise<string[]> {
  return (await endedAssignments(repositoryRoot)).map(({ value }) => value.assignmentId);
}

/**
 * Archives the assignments whose conversation is over and returns their IDs. Each file moves whole
 * to the archive folder in one rename, so a stop between two leaves both true, and the event that
 * ended the assignment stays its history. What is over is judged under the lock, since an
 * assignment made after a look without it may need one.
 */
export async function archiveConversationAssignments(input: {
  repositoryRoot: string;
  now?: Date;
}): Promise<string[]> {
  const { repositoryRoot } = input;
  const { base } = await state(repositoryRoot);
  const archive = resolve(base, ARCHIVE_DIRECTORY);
  await mkdir(archive, { recursive: true, mode: 0o700 });
  const release = await waitForLock(() =>
    acquireLock(resolve(base, WORKFORCE_LOCK_FILE), input.now ?? new Date()),
  );
  try {
    const ended = await endedAssignments(repositoryRoot);
    for (const { path, value } of ended)
      await rename(path, resolve(archive, `${value.assignmentId}.json`));
    await syncDirectory(archive);
    await dropOldest(archive);
    return ended.map(({ value }) => value.assignmentId);
  } finally {
    await release();
  }
}

/** A rename keeps a file's time, so it is still when the assignment last changed. */
async function dropOldest(archive: string): Promise<void> {
  const names = (await readdir(archive)).filter((name) => ASSIGNMENT_FILE.test(name));
  if (names.length <= MAXIMUM_ARCHIVED) return;
  const dated = await Promise.all(
    names.map(async (name) => ({ name, at: (await stat(resolve(archive, name))).mtimeMs })),
  );
  dated.sort((left, right) => left.at - right.at || inOneOrder(left.name, right.name));
  for (const { name } of dated.slice(0, names.length - MAXIMUM_ARCHIVED))
    await rm(resolve(archive, name), { force: true });
}

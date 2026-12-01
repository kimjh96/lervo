// One lock per stored owner-rule candidate, held while it is applied or withdrawn (#834), so a
// withdrawal never lands between an apply's write and its settle, and an apply never starts on a
// candidate a withdrawal is moving. A lock whose holder process is gone is taken over.
import { constants } from "node:fs";
import { randomUUID } from "node:crypto";
import { lstat, mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { resolve } from "node:path";

import { durableInstructionCandidateId } from "./durable-instruction-candidate.js";
import { RepositoryKnowledgeError } from "./types.js";

const LOCKS = ".lervo/state/knowledge/instruction-candidate-locks";
/** An apply commits the rule under the lock, so a waiter allows for a slow commit. */
const DEFAULT_WAIT_MS = 60_000;
const POLL_MS = 50;

function processIsAlive(processId: number): boolean {
  try {
    process.kill(processId, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

async function lockDirectory(repositoryRoot: string): Promise<string> {
  let directory = resolve(repositoryRoot);
  for (const segment of LOCKS.split("/")) {
    directory = resolve(directory, segment);
    await mkdir(directory, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") throw error;
    });
    const stats = await lstat(directory);
    if (!stats.isDirectory() || stats.isSymbolicLink())
      throw new RepositoryKnowledgeError(
        "knowledge_source_unsafe",
        "The instruction candidate lock directory is unsafe.",
      );
  }
  return directory;
}

/** Whether the lock at `path` belongs to a process that no longer runs. */
async function abandoned(path: string): Promise<boolean> {
  try {
    const value = JSON.parse(await readFile(path, "utf8")) as { processId?: unknown };
    return typeof value.processId === "number" && !processIsAlive(value.processId);
  } catch {
    // A lock being written has no content yet; it is not abandoned.
    return false;
  }
}

/**
 * Removes an abandoned lock without removing a newer one: two waiters may both find the same dead
 * holder, so the lock moves aside under a unique name first, and only the file that was judged
 * abandoned is removed. A live lock moved by mistake goes back.
 */
async function takeOver(path: string): Promise<void> {
  const judged = await lstat(path).catch(() => null);
  if (judged === null) return;
  const aside = `${path}.${process.pid}.${randomUUID()}.stale`;
  try {
    await rename(path, aside);
  } catch {
    return;
  }
  const moved = await lstat(aside).catch(() => null);
  if (moved !== null && moved.ino !== judged.ino) await rename(aside, path).catch(() => undefined);
  else await rm(aside, { force: true });
}

/** Runs `work` holding the candidate's lock; waits for another holder up to `waitMs`. */
export async function withDurableInstructionCandidateLock<T>(
  repositoryRoot: string,
  candidateId: string,
  work: () => Promise<T>,
  options: { waitMs?: number } = {},
): Promise<T> {
  if (!durableInstructionCandidateId.test(candidateId))
    throw new RepositoryKnowledgeError(
      "knowledge_source_unsafe",
      "The durable-instruction candidate ID is invalid.",
    );
  const path = resolve(await lockDirectory(repositoryRoot), `${candidateId}.lock`);
  const deadline = Date.now() + (options.waitMs ?? DEFAULT_WAIT_MS);
  for (;;) {
    let handle;
    try {
      handle = await open(
        path,
        constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0),
        0o600,
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      if (await abandoned(path)) await takeOver(path);
      else if (Date.now() >= deadline)
        throw new RepositoryKnowledgeError(
          "knowledge_materialization_busy",
          `Owner rule candidate ${candidateId} is being applied or withdrawn; try again shortly.`,
          undefined,
          { cause: error },
        );
      else await new Promise((resume) => setTimeout(resume, POLL_MS));
      continue;
    }
    try {
      await handle.writeFile(
        `${JSON.stringify({ processId: process.pid, createdAt: new Date().toISOString() })}\n`,
      );
      await handle.close();
      handle = undefined;
      return await work();
    } finally {
      await handle?.close();
      await rm(path, { force: true });
    }
  }
}

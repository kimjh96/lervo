// Issue #834, item 3: a stored owner-rule candidate that a later one replaces, or that repeats a
// rule already written, can be withdrawn before it is applied. Withdrawal moves the candidate's
// exact bytes aside, and restore puts them back, so nothing about the decision is lost (ADR-0561).
import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, rm } from "node:fs/promises";
import { resolve } from "node:path";

import { replaceFile } from "@lervo/filesystem-durability";

import {
  durableInstructionCandidateId,
  maximumDurableInstructionCandidateBytes,
  validateDurableInstructionCandidate,
  type DurableInstructionCandidateInspection,
} from "./durable-instruction-candidate.js";
import {
  loadDurableInstructionCandidate,
  removeDurableInstructionCandidate,
  storeDurableInstructionCandidate,
} from "./durable-instruction-candidate-store.js";
import { RepositoryKnowledgeError } from "./types.js";

const WITHDRAWN = ".lervo/state/knowledge/withdrawn-instruction-candidates";
/** Withdrawn candidates kept for restore; the oldest go first. */
const MAXIMUM_WITHDRAWN = 64;

function checkedId(candidateId: string): string {
  if (!durableInstructionCandidateId.test(candidateId))
    throw new RepositoryKnowledgeError(
      "knowledge_source_unsafe",
      "The durable-instruction candidate ID is invalid.",
    );
  return candidateId;
}

/** Each level owner-only and never a link; `create` makes a missing level. */
async function withdrawnDirectory(repositoryRoot: string, create = true): Promise<string> {
  let directory = resolve(repositoryRoot);
  for (const segment of WITHDRAWN.split("/")) {
    directory = resolve(directory, segment);
    if (create)
      await mkdir(directory, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "EEXIST") throw error;
      });
    const stats = await lstat(directory);
    if (!stats.isDirectory() || stats.isSymbolicLink())
      throw new RepositoryKnowledgeError(
        "knowledge_source_unsafe",
        "The withdrawn-candidate directory is unsafe.",
      );
  }
  return directory;
}

async function prune(directory: string): Promise<void> {
  const names = (await readdir(directory)).filter((name) =>
    /^kinstruction_[a-f0-9]{24}\.json$/u.test(name),
  );
  if (names.length <= MAXIMUM_WITHDRAWN) return;
  const dated = await Promise.all(
    names.map(async (name) => ({
      name,
      at: (await lstat(resolve(directory, name)).catch(() => null))?.mtimeMs ?? 0,
    })),
  );
  dated.sort((left, right) => left.at - right.at);
  for (const { name } of dated.slice(0, dated.length - MAXIMUM_WITHDRAWN))
    await rm(resolve(directory, name), { force: true });
}

/**
 * Withdraws a stored candidate that has not been applied: its bytes move to the withdrawn
 * directory and it leaves the apply queue. A rule already applied is retired instead.
 */
export async function withdrawDurableInstructionCandidate(input: {
  repositoryRoot: string;
  candidateId: string;
}): Promise<DurableInstructionCandidateInspection> {
  const candidate = await loadDurableInstructionCandidate({
    repositoryRoot: input.repositoryRoot,
    candidateId: checkedId(input.candidateId),
  });
  const { candidateHash: _hash, artifactPath: _path, ...stored } = candidate;
  const directory = await withdrawnDirectory(input.repositoryRoot);
  // The copy lands first, so a failure before the removal leaves the candidate where it was.
  await replaceFile(
    resolve(directory, `${candidate.candidateId}.json`),
    `${JSON.stringify(stored)}\n`,
    { mode: 0o600 },
  );
  await removeDurableInstructionCandidate({
    repositoryRoot: input.repositoryRoot,
    candidateId: candidate.candidateId,
    expectedCandidateHash: candidate.candidateHash,
  });
  await prune(directory);
  return candidate;
}

/**
 * Puts a withdrawn candidate back in the apply queue, with its original bytes and time. Only the
 * newest 64 withdrawals are kept, so an older one can no longer be restored.
 */
export async function restoreDurableInstructionCandidate(input: {
  repositoryRoot: string;
  candidateId: string;
}): Promise<DurableInstructionCandidateInspection> {
  const candidateId = checkedId(input.candidateId);
  // Each level is checked as on withdrawal, without creating one, so a linked parent is refused.
  const directory = await withdrawnDirectory(input.repositoryRoot, false).catch((error) => {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    throw new RepositoryKnowledgeError(
      "knowledge_source_unsafe",
      "No withdrawn durable-instruction candidate has that ID.",
      undefined,
      { cause: error },
    );
  });
  const path = resolve(directory, `${candidateId}.json`);
  let handle;
  let value: unknown;
  try {
    handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    const stats = await handle.stat();
    if (!stats.isFile() || stats.size > maximumDurableInstructionCandidateBytes) throw new Error();
    value = JSON.parse((await handle.readFile()).toString("utf8"));
  } catch (error) {
    throw new RepositoryKnowledgeError(
      "knowledge_source_unsafe",
      (error as NodeJS.ErrnoException).code === "ENOENT"
        ? "No withdrawn durable-instruction candidate has that ID."
        : "The withdrawn durable-instruction candidate cannot be read safely.",
      undefined,
      { cause: error },
    );
  } finally {
    await handle?.close();
  }
  const candidate = validateDurableInstructionCandidate(value);
  if (candidate.candidateId !== input.candidateId)
    throw new RepositoryKnowledgeError(
      "knowledge_source_unsafe",
      "The withdrawn durable-instruction candidate names another ID.",
    );
  const restored = await storeDurableInstructionCandidate({
    repositoryRoot: input.repositoryRoot,
    candidate,
  });
  await rm(path, { force: true });
  return restored;
}

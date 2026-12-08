// ADR-0777: a merge waits until every review of the work its pull request carries approves the
// head it would merge. The pull request's commits are those its fetched head holds beyond the
// fetched base; the work they carry, and whether its reviews approve the head, come from the
// repository's work ledger (`unapprovedHead`). Like the release hold, it reads local Git after one
// fetch and asks no forge (ADR-0700).
import { randomUUID } from "node:crypto";
import { lstat } from "node:fs/promises";

import { resolveProjectPaths } from "@lervo/project";
import { openReadOnlyProjectStorage } from "@lervo/project-storage";
import { unapprovedHead, type WorkLedger } from "@lervo/repository-knowledge";
import { readWorkLedger } from "@lervo/repository-knowledge-runtime";

import type { MergeRefusal } from "./checkout-merge-hold.js";
import {
  deleteRefs,
  fetchRefs,
  gitOutput,
  HEAD_REFS,
  mergedHead,
  type MergeCall,
  REMOTE,
  remoteBase,
} from "./checkout-merge-refs.js";
import { withinTerminalDeadline } from "./terminal-hook-budget.js";
import { findTerminalRepositoryRoot } from "./terminal-repository-root.js";
import { resolveTerminalRoots } from "./terminal-roots.js";

/** How long reading the ledger and Git may take; a check that does not answer refuses the merge. */
export const REVIEW_HOLD_BUDGET_MS = 5000;

/**
 * The work ledger of the repository the checkout at `directory` records into, which a linked
 * worktree's is its main checkout's (`terminal-roots.ts`), or null when no Lervo project contains
 * the checkout or the project keeps no event store: it has no reviews to hold a merge. A store that
 * is there and does not read throws, so the merge is refused, never let through unchecked.
 */
async function readLedger(directory: string): Promise<WorkLedger | null> {
  if ((await findTerminalRepositoryRoot(directory)) === null) return null;
  const { evidenceRoot } = await resolveTerminalRoots(directory);
  const present = await lstat(resolveProjectPaths(evidenceRoot).eventDatabase).then(
    () => true,
    (error: { code?: string }) => {
      if (error.code === "ENOENT") return false;
      throw error;
    },
  );
  if (!present) return null;
  const storage = await openReadOnlyProjectStorage(evidenceRoot);
  try {
    return readWorkLedger(storage);
  } finally {
    await storage.close();
  }
}

/**
 * Why the merges into the checkout at `directory` wait for a review, or null when they may run: the
 * first merge whose head some carried work's reviews do not approve. A ledger without a review
 * holds none and fetches nothing. A ledger, fetch, or Git read that fails, a merge whose head the
 * command does not name, or a timeout, refuses as unreadable.
 */
export async function readMergeReviewRefusal(
  directory: string,
  merges: readonly MergeCall[],
): Promise<MergeRefusal | null> {
  if (merges.length === 0) return null;
  const unreadable: MergeRefusal = {
    reason: "review_unreadable",
    pullRequest: merges[0]!.pullRequest ?? null,
  };
  const deadline = performance.now() + REVIEW_HOLD_BUDGET_MS;
  const refs = `${HEAD_REFS}/${randomUUID()}`;
  return withinTerminalDeadline(deadline, "review_hold", async () => {
    const ledger = await readLedger(directory);
    if (ledger === null || ![...ledger.records.values()].some(({ reviews }) => reviews !== null))
      return null;
    if ((await gitOutput(directory, ["remote", "get-url", REMOTE])) === null) return unreadable;
    const baseBranch = await remoteBase(directory);
    const base = `refs/remotes/${REMOTE}/${baseBranch}`;
    const named = await Promise.all(merges.map((merge) => mergedHead(directory, merge)));
    if (named.some((ref) => ref === null)) return unreadable;
    const heads = named.map((_, index) => `${refs}/review-${index}`);
    const refspecs = named.map((ref, index) => `+${ref}:${heads[index]}`);
    // The base too: a stale one would count commits it has since merged as the pull request's.
    if (!(await fetchRefs(directory, [`+refs/heads/${baseBranch}:${base}`, ...refspecs], deadline)))
      return unreadable;
    for (const [index, merge] of merges.entries()) {
      const head = await gitOutput(directory, [
        "rev-parse",
        "--verify",
        `${heads[index]}^{commit}`,
      ]);
      const listed =
        head === null ? null : await gitOutput(directory, ["rev-list", head, "--not", base]);
      if (head === null || listed === null) return unreadable;
      const commits = new Set(listed.split("\n").filter((line) => line !== ""));
      const held = unapprovedHead(ledger, commits, head);
      if (held.length > 0)
        return {
          reason: "review_unapproved" as const,
          pullRequest: merge.pullRequest ?? null,
          review: { head, held },
        };
    }
    return null;
  })
    .catch(() => unreadable)
    .finally(() => deleteRefs(directory, refs));
}

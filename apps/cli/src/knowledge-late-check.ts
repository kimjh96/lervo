// A check that finishes after its hook stopped waiting (ADR-0855). Each check has one ID, so a
// reader counts one action per ID however many records name it, and exactly one side owns each
// check's result: the check that finished in time, or the hook that stopped waiting and let the
// action run. A Git hook and its gate are two processes, so they settle it with one claim link
// under the checkout's Git directory, whose target is the gate's decision; a provider hook and its
// check share one process, and the deadline's abort signal settles it there.
import { createHash } from "node:crypto";
import { lstat, readdir, rm, symlink } from "node:fs/promises";
import { basename, join } from "node:path";

import type { KnowledgeGateAction } from "./knowledge-action-gate.js";

/** What a check ID may hold; schema 29's `checkId` pattern. */
const CHECK_ID = /^[A-Za-z0-9._-]{1,64}$/u;
/**
 * How old a claim link is before any gate removes it: a hook that won and was stopped before it
 * removed its link, or a gate that lost and died before it recorded. A gate never runs this long.
 */
const STALE_CLAIM_MS = 10 * 60 * 1_000;

/** Who owns a check's result: the gate that decided in time, or the hook that stopped waiting. */
export type CheckClaimOwner = "gate" | "hook";

/**
 * What a gate decided: let the action run, or hold it with the words the person is shown. The
 * claim link's target is the outcome, so the hook acts on it at its deadline without waiting for
 * the gate to record; the Git hook's own target is `deadline`.
 */
export type CheckDecision = { outcome: "allowed" } | { outcome: "held"; reason: string };

export interface CheckClaim {
  /** The check's ID, the claim link's name, which the hook's marker line also carries. */
  id: string;
  /**
   * Settles who owns the result, once: the first call's decision and answer are every later
   * call's. A held decision's reason is shown before the link names it, so a hook that reads
   * `held` has the reason to print, and not when the hook has already given up, since the action
   * ran. A check the hook gave up on removes the claim link, whose last reader it is.
   */
  settle(decision: CheckDecision): Promise<CheckClaimOwner>;
  /**
   * Whether no one has taken the claim yet. The hook takes it before it lets the action run past
   * its deadline, so what a gate read before it finds the claim open was read before the action.
   */
  open(): Promise<boolean>;
  /** The decision this gate published by taking the claim, or null when it has not taken it. */
  published(): CheckDecision["outcome"] | null;
}

/**
 * The claim a Git hook named for its gate (`--claim <path>`), or null when it is not a claim path.
 * `show` writes a held decision's reason where the hook reads it, the gate's output.
 */
export function checkClaimAt(path: string, show: (reason: string) => void): CheckClaim | null {
  const id = basename(path);
  if (!CHECK_ID.test(id)) return null;
  let settled: Promise<CheckClaimOwner> | undefined;
  let published: CheckDecision["outcome"] | null = null;
  return {
    id,
    settle: (decision) => {
      if (settled !== undefined) return settled;
      settled = showUnlessTaken(decision, path, show)
        .then(() => symlink(decision.outcome, path))
        .then(
          () => {
            published = decision.outcome;
            return "gate" as const;
          },
          async (error: unknown) => {
            if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
            await rm(path, { force: true });
            return "hook" as const;
          },
        );
      return settled;
    },
    open: async () => !(await claimTaken(path)),
    published: () => published,
  };
}

/**
 * Shows a held decision's reason unless the hook already took the claim. A hook that takes it
 * between this look and the gate's link removed the output first, so the reason reaches no one. A
 * look that fails shows it: the gate then holds the action by its exit status, never without words.
 */
async function showUnlessTaken(
  decision: CheckDecision,
  path: string,
  show: (reason: string) => void,
): Promise<void> {
  if (decision.outcome === "held" && !(await claimTaken(path).catch(() => false)))
    show(decision.reason);
}

/** Whether the claim link at `path` is there: the hook or this gate has settled the check. */
function claimTaken(path: string): Promise<boolean> {
  return lstat(path).then(
    () => true,
    (error: unknown) => {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw error;
    },
  );
}

/**
 * Removes the claim links in `directory` older than `STALE_CLAIM_MS` at `now`, and returns how
 * many. A link that is gone meanwhile was removed by its hook or gate; any other failure rejects.
 */
export async function removeStaleCheckClaims(directory: string, now: Date): Promise<number> {
  const names = await readdir(directory).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  });
  let removed = 0;
  for (const name of names) {
    if (!CHECK_ID.test(name)) continue;
    const path = join(directory, name);
    const stats = await lstat(path).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    });
    if (stats === null || !stats.isSymbolicLink()) continue;
    if (now.getTime() - stats.mtimeMs < STALE_CLAIM_MS) continue;
    await rm(path, { force: true });
    removed += 1;
  }
  return removed;
}

/**
 * A provider pre-tool check's ID: the SHA-256 of the session, the hook occasion (the tool use,
 * or the hook's time where the provider names none), and the action, so the hook's record of an
 * action it let run and the check's late record of the same action carry the same ID.
 */
export function providerCheckId(
  providerSessionId: string,
  occasion: string,
  action: KnowledgeGateAction,
): string {
  return createHash("sha256")
    .update(JSON.stringify([providerSessionId, occasion, action]))
    .digest("hex");
}

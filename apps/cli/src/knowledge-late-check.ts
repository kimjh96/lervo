// A check that finishes after its hook stopped waiting (ADR-0855). Each check has one ID, so a
// reader counts one action per ID however many records name it, and exactly one side owns each
// check's result: the check that finished in time, or the hook that stopped waiting and let the
// action run. A Git hook and its gate are two processes, so they settle it with one claim link
// under the checkout's Git directory; a provider hook and its check share one process, and the
// deadline's abort signal settles it there.
import { createHash } from "node:crypto";
import { lstat, readdir, rm, symlink } from "node:fs/promises";
import { basename, join } from "node:path";

import type { KnowledgeGateAction } from "./knowledge-action-gate.js";

/** What a check ID may hold; schema 29's `checkId` pattern. */
const CHECK_ID = /^[A-Za-z0-9._-]{1,64}$/u;
/** The claim link's target when the gate decided in time; the Git hook writes `deadline`. */
const GATE_WON = "gate";
/**
 * How old a claim link is before any gate removes it: a hook that won and was stopped before it
 * removed its link, or a gate that lost and died before it recorded. A gate never runs this long.
 */
const STALE_CLAIM_MS = 10 * 60 * 1_000;

/** Who owns a check's result: the gate that decided in time, or the hook that stopped waiting. */
export type CheckClaimOwner = "gate" | "hook";

export interface CheckClaim {
  /** The check's ID, the claim link's name, which the hook's marker line also carries. */
  id: string;
  /**
   * Settles who owns the result, once: the first answer is every later call's answer. A check the
   * hook gave up on removes the claim link, whose last reader it is.
   */
  settle(): Promise<CheckClaimOwner>;
}

/** The claim a Git hook named for its gate (`--claim <path>`), or null when it is not a claim path. */
export function checkClaimAt(path: string): CheckClaim | null {
  const id = basename(path);
  if (!CHECK_ID.test(id)) return null;
  let settled: Promise<CheckClaimOwner> | undefined;
  return {
    id,
    settle: () =>
      (settled ??= symlink(GATE_WON, path).then(
        () => "gate" as const,
        async (error: unknown) => {
          if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
          await rm(path, { force: true });
          return "hook" as const;
        },
      )),
  };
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

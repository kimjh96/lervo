// ADR-0695, "No race with a join": the sweep's two marks on a workspace's launch records. Join and
// open serialize only on the launch records lock, so the sweep checks again and marks
// `retiring` under that lock right before it removes a worktree, then releases it, so a removal of
// several gigabytes blocks no launch. The marks are the sweep's own, apart from the owner's
// `retiredAt`, and go on every record of the workspace, so a join finds them from its ID alone.
import {
  type HostedLaunchRecord,
  hostedLaunchRecordsOf,
  rewriteHostedLaunchRecords,
} from "./hosted-launch-records.js";
import type { SweptMark } from "./swept-mark.js";

/** What a restore needs, written with the `retiring` mark. */
export type RestoreData = Omit<SweptMark, "state" | "at">;

/**
 * Why the sweep may not mark a workspace `retiring`; the sweep skips it. `not_free` is the sweep's
 * own last check under the lock, such as the session host now showing the conversation.
 */
export type RetiringRefusal =
  "launched_since" | "owner_retired" | "already_marked" | "unknown" | "not_free";

function marked(
  records: HostedLaunchRecord[],
  workspaceId: string,
  mark: (record: HostedLaunchRecord) => HostedLaunchRecord,
): HostedLaunchRecord[] {
  return records.map((record) => (record.workspaceId === workspaceId ? mark(record) : record));
}

/**
 * Marks the workspace `retiring` with its restore data, under the launch records lock that join
 * and open take. It refuses, writing nothing, when a launch of it was prepared at or after `since`
 * (the time the sweep's check began), when the owner retired it, when it is already marked, or when
 * `stillFree`, asked last under the lock, says it is no longer free.
 */
export async function markConversationRetiring(
  path: string,
  workspaceId: string,
  input: { since: string; at: string; restore: RestoreData; stillFree: () => Promise<boolean> },
): Promise<{ marked: true } | { marked: false; reason: RetiringRefusal }> {
  let outcome: { marked: true } | { marked: false; reason: RetiringRefusal } = {
    marked: false,
    reason: "unknown",
  };
  await rewriteHostedLaunchRecords(path, async (records) => {
    const own = records.filter((record) => record.workspaceId === workspaceId);
    const refusal: RetiringRefusal | null =
      own.length === 0
        ? "unknown"
        : own.some((record) => record.retiredAt !== undefined)
          ? "owner_retired"
          : own.some((record) => record.swept !== undefined)
            ? "already_marked"
            : own.some((record) => record.preparedAt >= input.since)
              ? "launched_since"
              : null;
    if (refusal !== null || !(await input.stillFree())) {
      outcome = { marked: false, reason: refusal ?? "not_free" };
      return records;
    }
    outcome = { marked: true };
    const swept: SweptMark = { state: "retiring", at: input.at, ...input.restore };
    return marked(records, workspaceId, (record) => ({ ...record, swept }));
  });
  return outcome;
}

/** Marks a `retiring` workspace `retired` once its worktree is gone; restore data stays. */
export async function markConversationRetired(
  path: string,
  workspaceId: string,
  at: string,
): Promise<void> {
  await rewriteHostedLaunchRecords(path, (records) =>
    marked(records, workspaceId, (record) =>
      record.swept?.state === "retiring"
        ? { ...record, swept: { ...record.swept, state: "retired", at } }
        : record,
    ),
  );
}

function withoutMark(
  records: HostedLaunchRecord[],
  workspaceId: string,
  states: readonly SweptMark["state"][],
): HostedLaunchRecord[] {
  return marked(records, workspaceId, (record) => {
    if (record.swept === undefined || !states.includes(record.swept.state)) return record;
    const { swept: _cleared, ...rest } = record;
    return rest;
  });
}

/**
 * Clears a `retiring` mark whose worktree is still whole, as the next sweep does after one died
 * before it removed anything; the conversation is then judged again. A `retired` mark stays, since
 * its worktree is gone and the mark holds what brings it back.
 */
export async function clearRetiringMark(path: string, workspaceId: string): Promise<void> {
  await rewriteHostedLaunchRecords(path, (records) =>
    withoutMark(records, workspaceId, ["retiring"]),
  );
}

/** Drops the mark once a join or open brought the worktree back from it. */
export async function forgetSweptMark(path: string, workspaceId: string): Promise<void> {
  await rewriteHostedLaunchRecords(path, (records) =>
    withoutMark(records, workspaceId, ["retiring", "retired"]),
  );
}

/**
 * The sweep's mark on a workspace, or null when it has none. Any kept record of the workspace
 * carries it, so a join finds it from the workspace ID alone, even with no lead record left.
 */
export async function sweptMarkOf(path: string, workspaceId: string): Promise<SweptMark | null> {
  const records = await hostedLaunchRecordsOf(path, workspaceId);
  return records.findLast((record) => record.swept !== undefined)?.swept ?? null;
}

// ADR-0968: how much a checkout's record of written breaks keeps, and in which order it drops the
// rest. What is dropped is counted in the record, so a full one never reads as fewer breaks.
import {
  writtenBreakState,
  type WrittenBreak,
  type WrittenBreakState,
} from "./owner-rule-written-break.js";
import type { WrittenCommit, WrittenRecord } from "./owner-rule-written-record.js";

/** Commits and breaks a checkout keeps, newest last. */
const MAXIMUM_COMMITS = 128;
const MAXIMUM_BREAKS = 64;

/** The record with what its bounds dropped counted. */
function withDropped(
  record: WrittenRecord,
  commits: readonly WrittenCommit[],
  breaks: readonly WrittenBreak[],
): WrittenRecord {
  if (commits.length + breaks.length === 0) return record;
  const before = record.dropped ?? { commits: 0, breaks: 0, untold: 0, open: 0, newestAt: "" };
  const times = [...commits.map(({ seenAt }) => seenAt), ...breaks.map(({ foundAt }) => foundAt)];
  return {
    ...record,
    dropped: {
      commits: before.commits + commits.length,
      breaks: before.breaks + breaks.length,
      untold:
        before.untold + breaks.filter((item) => writtenBreakState(item) === "undelivered").length,
      open: (before.open ?? 0) + breaks.filter(isOpen).length,
      newestAt: [before.newestAt, ...times].sort().at(-1)!,
    },
  };
}

/**
 * The order breaks are dropped in: those done with, those a review ended, those told that still
 * stand, and last those still to be told.
 */
const DROP_RANK: Record<WrittenBreakState, number> = {
  rule_ended: 0,
  gone_before_delivery: 0,
  corrected_in_turn: 0,
  corrected_later: 0,
  cleared: 1,
  undecided: 1,
  delivered: 2,
  unseen: 2,
  unanswered: 2,
  postponed: 2,
  disputed: 2,
  reopened: 2,
  undelivered: 3,
};
const dropRank = (item: WrittenBreak) => DROP_RANK[writtenBreakState(item)];
/** Told, and dropped before it was known what became of them. */
const isOpen = (item: WrittenBreak) => dropRank(item) === DROP_RANK.delivered;

/** The record without `count` of its breaks, the oldest of the least needed first, and counted. */
export function withoutWrittenBreaks(record: WrittenRecord, count: number): WrittenRecord {
  const dropped = new Set(
    // The sort is stable, so breaks of one rank stay oldest first.
    record.breaks
      .toSorted((left, right) => dropRank(left) - dropRank(right))
      .slice(0, Math.max(0, count)),
  );
  const kept = { ...record, breaks: record.breaks.filter((item) => !dropped.has(item)) };
  return withDropped(kept, [], [...dropped]);
}

/** What a checkout keeps, the rest counted as dropped; a commit still to be checked never is. */
export function boundedWrittenRecord(record: WrittenRecord): WrittenRecord {
  const past = record.commits.length - MAXIMUM_COMMITS;
  const stays = (commit: WrittenCommit, at: number) => at >= past || commit.state !== "done";
  const commits = record.commits.filter(stays);
  const dropped = record.commits.filter((commit, at) => !stays(commit, at));
  return withoutWrittenBreaks(
    withDropped({ ...record, commits }, dropped, []),
    record.breaks.length - MAXIMUM_BREAKS,
  );
}

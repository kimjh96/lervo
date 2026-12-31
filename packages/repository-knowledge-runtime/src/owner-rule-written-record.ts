// ADR-0968: what the agents' commits in one checkout were judged to have broken in the text they
// wrote. This module is the record's shape and the pure decisions on its commits. A break and its
// state are `owner-rule-written-break.ts`'s, telling and following one `owner-rule-written-told.ts`'s,
// its answer `owner-rule-written-answer.ts`'s, and `owner-rule-written-store.ts` keeps the record.
import { createHash } from "node:crypto";

import { sendBackRuleText } from "./owner-rule-send-back-record.js";
import type { WrittenBreak } from "./owner-rule-written-break.js";
import type { ConfirmedWrittenBreak, WrittenJudgment } from "./owner-rule-written-judge.js";

/** The most commits one check claims; a later call claims the rest. */
const COMMITS_PER_CLAIM = 4;
/** How often a commit's judgment is tried; what is still not read then is counted unchecked. */
const MAXIMUM_ATTEMPTS = 2;
/** How many of a commit's unread files are kept by name; all of them are counted. */
const UNCHECKED_NAMED = 10;

/** How many files were not read, and the first of them by name. */
interface UncheckedFiles {
  files: number;
  named: string[];
}

export interface WrittenCommit {
  hash: string;
  /** Where HEAD was before it, so an amended commit gives only the amendment. */
  previous: string | null;
  /** The branch it was made on; null for a detached HEAD. */
  branch: string | null;
  /** `waiting` for a check, being `checked`, or `done`. */
  state: "waiting" | "checking" | "done";
  seenAt: string;
  /** When the running check claimed it. */
  since?: string;
  attempts: number;
  /** Only these files are still to be judged; absent when every file is. */
  only?: string[];
  /** Files no judgment read whole: too long, or a call that failed each time. */
  unchecked: UncheckedFiles;
  /** Whether nothing of it was read: its diff or the rules could not be. */
  unread: boolean;
  cleared: number;
  undecided: number;
}

/** What the record's bounds dropped since it began, which no other count of it holds. */
interface DroppedWritten {
  commits: number;
  breaks: number;
  /** Those of `breaks` no call was denied for, though their line was not seen gone. */
  untold: number;
  /** Those of `breaks` told whose end was not known; absent in a record from before it was counted. */
  open?: number;
  /** When the newest of them was seen or found. */
  newestAt: string;
}

/** What Git said at one commit HEAD was on: which commits it does not contain. */
export interface OutsideHead {
  head: string;
  commits: string[];
}

export interface WrittenRecord {
  schemaVersion: 1;
  /** The checkout's path. */
  checkout: string;
  /** The commit HEAD was on at the last look, and when that was. */
  head: string;
  lookedAt: string;
  /** Since when Git could not say which commits were made after that look; absent once it could. */
  unlistedSince?: string;
  /** Since when the work records of postponed breaks could not be read; absent once they could. */
  postponedUnreadSince?: string;
  commits: WrittenCommit[];
  breaks: WrittenBreak[];
  /** Kept so a tool call asks Git again only once HEAD moved; absent until a break waited elsewhere. */
  outside?: OutsideHead;
  /** Absent while nothing was dropped. */
  dropped?: DroppedWritten;
  updatedAt: string;
}

/** A commit a check has yet to claim. */
const waitingCommit = (
  { hash, previous, branch }: Pick<WrittenCommit, "hash" | "previous" | "branch">,
  seenAt: string,
): WrittenCommit => ({
  hash,
  previous,
  branch,
  state: "waiting",
  seenAt,
  attempts: 0,
  unchecked: { files: 0, named: [] },
  unread: false,
  cleared: 0,
  undecided: 0,
});

/**
 * A checkout first seen: what it already held was not written while Lervo looked, except the
 * `commits` made there since the session reached it, oldest first.
 */
export function firstWrittenRecord(
  checkout: string,
  head: string,
  now: Date,
  commits: readonly Pick<WrittenCommit, "hash" | "previous" | "branch">[] = [],
): WrittenRecord {
  const at = now.toISOString();
  return {
    schemaVersion: 1,
    checkout,
    head,
    lookedAt: at,
    commits: commits.map((commit) => waitingCommit(commit, at)),
    breaks: [],
    updatedAt: at,
  };
}

/** The record once HEAD moved to `head` over `commits`, oldest first; one already seen stays. */
export function withNewCommits(
  record: WrittenRecord,
  head: string,
  commits: readonly Pick<WrittenCommit, "hash" | "previous" | "branch">[],
  now: Date,
): WrittenRecord {
  const at = now.toISOString();
  const { unlistedSince: _unlisted, ...listed } = record;
  const seen = new Set([record.head, ...record.commits.map(({ hash }) => hash)]);
  const added = commits
    .filter(({ hash }) => !seen.has(hash))
    .map((commit) => waitingCommit(commit, at));
  return { ...listed, head, lookedAt: at, commits: [...record.commits, ...added], updatedAt: at };
}

/** The record when Git could not list the new commits: the look stays where it was, and says so. */
export function withUnlistedCommits(record: WrittenRecord, now: Date): WrittenRecord {
  const at = now.toISOString();
  return { ...record, unlistedSince: record.unlistedSince ?? at, updatedAt: at };
}

/**
 * The record with what Git said of HEAD, for the commits its breaks name: each is one HEAD does not
 * contain, asked of a line that is not there. What a commit contains never changes, so an answer at
 * the same HEAD adds to the kept one, and one at another HEAD replaces it.
 */
export function withOutsideHead(record: WrittenRecord, said: OutsideHead | null): WrittenRecord {
  if (said === null || said.commits.length === 0) return record;
  const kept = record.outside?.head === said.head ? record.outside.commits : [];
  const named = new Set(record.breaks.map(({ commit }) => commit));
  const commits = [...new Set([...kept, ...said.commits])].filter((commit) => named.has(commit));
  if (record.outside?.head === said.head && commits.length === kept.length) return record;
  return { ...record, outside: { head: said.head, commits } };
}

/** A check that ended with no result: its process was stopped. */
const expired = (commit: WrittenCommit, now: Date, expiresMs: number) =>
  commit.state === "checking" && now.getTime() - Date.parse(commit.since ?? "") >= expiresMs;

/** Whether a check would claim or close any commit now. */
export function writtenCommitsWait(record: WrittenRecord, now: Date, expiresMs: number): boolean {
  return record.commits.some(
    (commit) => commit.state === "waiting" || expired(commit, now, expiresMs),
  );
}

/**
 * Claims the oldest waiting commits for one check. A claim older than `expiresMs` is taken over; one
 * that expired on its last attempt is done, and says that nothing of it was read.
 */
export function claimWrittenCommits(
  record: WrittenRecord,
  now: Date,
  expiresMs: number,
): { record: WrittenRecord; claimed: WrittenCommit[] } {
  const claimed: WrittenCommit[] = [];
  const at = now.toISOString();
  const commits = record.commits.map((commit): WrittenCommit => {
    const stopped = expired(commit, now, expiresMs);
    if (commit.state !== "waiting" && !stopped) return commit;
    if (stopped && commit.attempts >= MAXIMUM_ATTEMPTS) return doneUnread(commit);
    if (claimed.length === COMMITS_PER_CLAIM) return commit;
    const next = {
      ...commit,
      state: "checking" as const,
      since: at,
      attempts: commit.attempts + 1,
    };
    claimed.push(next);
    return next;
  });
  return { record: { ...record, commits, updatedAt: at }, claimed };
}

const withUnchecked = (unchecked: UncheckedFiles, paths: readonly string[]): UncheckedFiles => ({
  files: unchecked.files + paths.length,
  named: [...unchecked.named, ...paths].slice(0, UNCHECKED_NAMED),
});

/** A retry of some files leaves those unread; a commit no judgment read is unread whole. */
function doneUnread(commit: WrittenCommit): WrittenCommit {
  const { since: _since, only, ...rest } = commit;
  return only === undefined
    ? { ...rest, state: "done", unread: true }
    : { ...rest, state: "done", unchecked: withUnchecked(commit.unchecked, only) };
}

/** The commit after an attempt: files whose call failed wait for the last attempt. */
function afterAttempt(commit: WrittenCommit, judgment: WrittenJudgment | null): WrittenCommit {
  const { since: _since, only: _only, ...rest } = commit;
  const again = commit.attempts < MAXIMUM_ATTEMPTS;
  if (judgment === null) return again ? { ...commit, state: "waiting" } : doneUnread(commit);
  const failed = new Set(judgment.failed);
  const counted = {
    ...rest,
    cleared: commit.cleared + judgment.cleared,
    undecided: commit.undecided + judgment.undecided,
  };
  // A file that waits for the last attempt is read whole again then, so it is counted only then.
  const unread = judgment.tooLong.filter((path) => !failed.has(path));
  return again && failed.size > 0
    ? {
        ...counted,
        state: "waiting",
        only: judgment.failed,
        unchecked: withUnchecked(commit.unchecked, unread),
      }
    : {
        ...counted,
        state: "done",
        unchecked: withUnchecked(commit.unchecked, [...unread, ...failed]),
      };
}

const breakId = (ruleId: string, path: string, quote: string, commit: string) =>
  createHash("sha256").update(`${ruleId}\0${path}\0${quote}\0${commit}`).digest("hex").slice(0, 16);

/**
 * Records one claimed commit's judgment, null when nothing of it could be read. Nothing is recorded
 * when another check took the claim over. A break whose line an open break already names on the
 * same branch, or one already told on any, is not added: a commit written again, as by a squash or on
 * another branch, carries the same lines.
 */
export function finishWrittenCommit(
  record: WrittenRecord,
  claim: WrittenCommit,
  judgment: WrittenJudgment | null,
  now: Date,
): WrittenRecord {
  const held = record.commits.find(({ hash }) => hash === claim.hash);
  if (held?.state !== "checking" || held.since !== claim.since) return record;
  const at = now.toISOString();
  const place = (item: { ruleId: string; path: string; quote: string }) =>
    `${item.ruleId}\0${item.path}\0${item.quote}`;
  const { branch } = held;
  const open = new Set(
    record.breaks
      .filter(({ goneAt }) => goneAt === undefined)
      .filter((item) => item.branch === branch || item.deliveredAt !== undefined)
      .map(place),
  );
  const added = (judgment?.breaks ?? []).flatMap((found: ConfirmedWrittenBreak): WrittenBreak[] => {
    const { path, quote, ruleWords, reason } = found;
    const { ruleId, text } = found.rule;
    if (open.has(place({ ruleId, path, quote }))) return [];
    open.add(place({ ruleId, path, quote }));
    const id = breakId(ruleId, path, quote, claim.hash);
    const rule = sendBackRuleText(text);
    const commit = claim.hash;
    return [{ id, ruleId, rule, ruleWords, path, quote, reason, commit, branch, foundAt: at }];
  });
  return {
    ...record,
    commits: record.commits.map((commit) =>
      commit === held ? afterAttempt(held, judgment) : commit,
    ),
    breaks: [...record.breaks, ...added],
    updatedAt: at,
  };
}

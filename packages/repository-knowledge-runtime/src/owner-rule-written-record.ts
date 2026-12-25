// ADR-0968: what the agents' commits in one checkout were judged to have broken in the text they
// wrote, and what became of each break. A written line can still be corrected, unlike words already
// shown, so a break is followed until its line is gone. This module is the record's shape and the
// pure decisions on it; `owner-rule-written-store.ts` keeps it.
import { createHash } from "node:crypto";

import { sendBackRuleText } from "./owner-rule-send-back-record.js";
import type { ConfirmedWrittenBreak, WrittenJudgment } from "./owner-rule-written-judge.js";

/** The most commits one check claims; a later call claims the rest. */
const COMMITS_PER_CLAIM = 4;
/** How often a commit's judgment is tried; what is still not read then is counted unchecked. */
const MAXIMUM_ATTEMPTS = 2;
/** The most breaks one denial carries; the rest go with the next call. */
const BREAKS_PER_DENIAL = 3;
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

export interface WrittenBreak {
  id: string;
  ruleId: string;
  /** The rule's text, cut as a send-back's is. */
  rule: string;
  ruleWords: string;
  path: string;
  quote: string;
  reason: string;
  commit: string;
  /** The branch its commit was made on; null for a detached HEAD. */
  branch: string | null;
  foundAt: string;
  /** When a tool call was denied for it. */
  deliveredAt?: string;
  /** When a delivery found that the owner had ended its rule (ADR-0955). */
  endedAt?: string;
  /** The first turn end after its delivery that could read its file. */
  turnEndedAt?: string;
  /** When its line was first seen gone from its file, where its commit was made. */
  goneAt?: string;
}

/** What the record's bounds dropped since it began, which no other count of it holds. */
interface DroppedWritten {
  commits: number;
  breaks: number;
  /** Those of `breaks` no call was denied for, though their line was not seen gone. */
  untold: number;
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
  commits: WrittenCommit[];
  breaks: WrittenBreak[];
  /** Kept so a tool call asks Git again only once HEAD moved; absent until a break waited elsewhere. */
  outside?: OutsideHead;
  /** Absent while nothing was dropped. */
  dropped?: DroppedWritten;
  updatedAt: string;
}

/** What became of a break. `left`: its line was still there when the turn it was told in ended. */
export type WrittenBreakState =
  | "undelivered"
  | "rule_ended"
  | "gone_before_delivery"
  | "delivered"
  | "corrected_in_turn"
  | "corrected_later"
  | "left";

export function writtenBreakState(item: WrittenBreak): WrittenBreakState {
  if (item.endedAt !== undefined) return "rule_ended";
  if (item.deliveredAt === undefined)
    return item.goneAt === undefined ? "undelivered" : "gone_before_delivery";
  if (item.goneAt === undefined) return item.turnEndedAt === undefined ? "delivered" : "left";
  return item.goneAt === item.turnEndedAt ? "corrected_in_turn" : "corrected_later";
}

/**
 * Whether a break's line stands in its file now: `unknown` for a file that could not be read, and
 * `not_looked` where the checkout does not stand on its commit, or it was found after the look.
 */
export type WrittenLinePresence = "present" | "gone" | "unknown" | "not_looked";

/** A checkout first seen: what it already held was not written while Lervo looked. */
export function firstWrittenRecord(checkout: string, head: string, now: Date): WrittenRecord {
  const at = now.toISOString();
  return {
    schemaVersion: 1,
    checkout,
    head,
    lookedAt: at,
    commits: [],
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
    .map(({ hash, previous, branch }): WrittenCommit => ({
      hash,
      previous,
      branch,
      state: "waiting",
      seenAt: at,
      attempts: 0,
      unchecked: { files: 0, named: [] },
      unread: false,
      cleared: 0,
      undecided: 0,
    }));
  return { ...listed, head, lookedAt: at, commits: [...record.commits, ...added], updatedAt: at };
}

/** The record when Git could not list the new commits: the look stays where it was, and says so. */
export function withUnlistedCommits(record: WrittenRecord, now: Date): WrittenRecord {
  const at = now.toISOString();
  return { ...record, unlistedSince: record.unlistedSince ?? at, updatedAt: at };
}

/**
 * The record with what Git said of HEAD, for the commits its breaks name. What a commit contains never
 * changes, so an answer at the same HEAD adds to the kept one, and one at another HEAD replaces it.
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

/** The breaks no tool call was denied for that still may be. */
export function undeliveredWrittenBreaks(record: WrittenRecord): WrittenBreak[] {
  return record.breaks.filter((item) => writtenBreakState(item) === "undelivered");
}

/**
 * Takes the breaks one denial carries, oldest first. One whose line is already gone, or whose rule
 * the owner ended, is marked so and not told; one not looked at waits for a call that can look.
 */
export function takeWrittenBreaks(
  record: WrittenRecord,
  look: {
    presence: (item: WrittenBreak) => WrittenLinePresence;
    ended: (ruleId: string) => boolean;
  },
  now: Date,
): { record: WrittenRecord; taken: WrittenBreak[] } {
  const at = now.toISOString();
  const taken: WrittenBreak[] = [];
  let changed = false;
  const breaks = record.breaks.map((item) => {
    const found = writtenBreakState(item) === "undelivered" ? look.presence(item) : "not_looked";
    if (found === "not_looked") return item;
    let next: WrittenBreak | null = null;
    if (look.ended(item.ruleId)) next = { ...item, endedAt: at };
    else if (found === "gone") next = { ...item, goneAt: at };
    else if (taken.length < BREAKS_PER_DENIAL) {
      next = { ...item, deliveredAt: at };
      taken.push(next);
    }
    changed ||= next !== null;
    return next ?? item;
  });
  return { record: changed ? { ...record, breaks, updatedAt: at } : record, taken };
}

/** Marks `taken` undelivered again: the hook that took them stopped waiting before its answer. */
export function returnWrittenBreaks(
  record: WrittenRecord,
  taken: readonly WrittenBreak[],
): WrittenRecord {
  const ours = new Map(taken.map((item) => [item.id, item.deliveredAt]));
  const breaks = record.breaks.map((item) => {
    if (item.deliveredAt === undefined || ours.get(item.id) !== item.deliveredAt) return item;
    if (item.turnEndedAt !== undefined || item.goneAt !== undefined) return item;
    const { deliveredAt: _at, ...undelivered } = item;
    return undelivered;
  });
  return { ...record, breaks };
}

/** The delivered breaks whose line was not seen gone yet. */
export function followedWrittenBreaks(record: WrittenRecord): WrittenBreak[] {
  return record.breaks.filter((item) => ["delivered", "left"].includes(writtenBreakState(item)));
}

/** What a turn's end finds of the delivered breaks; one it cannot read stays as it is. */
export function settleWrittenBreaks(
  record: WrittenRecord,
  presence: (item: WrittenBreak) => WrittenLinePresence,
  now: Date,
): WrittenRecord {
  const at = now.toISOString();
  const followed = new Set(followedWrittenBreaks(record));
  let changed = false;
  const breaks = record.breaks.map((item) => {
    const found = followed.has(item) ? presence(item) : "not_looked";
    if (found === "unknown" || found === "not_looked") return item;
    if (found === "present" && item.turnEndedAt !== undefined) return item;
    changed = true;
    return {
      ...item,
      turnEndedAt: item.turnEndedAt ?? at,
      ...(found === "gone" ? { goneAt: at } : {}),
    };
  });
  return changed ? { ...record, breaks, updatedAt: at } : record;
}

import { readPrivateRecord, writePrivateRecord } from "@lervo/repository-knowledge-runtime";

import {
  PRIVATE_STATE_DIRECTORY,
  readPrivateStateView,
  writePrivateStateView,
} from "./private-state-file.js";

/**
 * ADR-0561 notice fields of one effect: what Lervo did, to what, why, who agreed, and the undo.
 * Targets and reviewers are bounded identifiers, never document bodies or secrets.
 */
export interface LearnedEffectNotice {
  effect: string;
  targets: string[];
  reason: string;
  crossCheck: { reviewers: string[]; verdict: string };
  undo: string;
}

/** Why the knowledge store's rules could not be read for a notice (ADR-0687). */
export type LearnedStoreUnread = "policy_unreadable" | "store_unreadable";

/** ADR-0549: one thing Lervo committed or applied, with the reason it records. */
export interface LearnedScopeNotice {
  outcome: "derived" | "unsure";
  paths: string[];
  actions: string[];
  reasonIds: string[];
  /** ADR-0729: the derivation placed the rule in `every_reply`; absent otherwise. */
  everyReply?: true;
}

/** What Lervo's review of standing owner rules did to one (ADR-1068). */
export const LEARNED_RULE_REVIEW_OUTCOMES = [
  "ended",
  "replaced",
  "part_ended",
  "part_replaced",
] as const;

export interface LearnedRuleReviewNotice {
  outcome: (typeof LEARNED_RULE_REVIEW_OUTCOMES)[number];
  /** The rule that took the place of it, or of part of it. */
  by?: string;
}

export interface LearnedNoticeEntry {
  kind: "owner_rule" | "skill" | "canonical" | "freshness" | "effect" | "updated";
  path: string;
  title: string | null;
  /** The rule's text could not be read, so its title is unknown. */
  textUnread?: true;
  /** Repository-relative Markdown link targets the change added; canonical documents only. */
  links: string[];
  /** ADR-0561: generated owner rules this owner rule replaced in the same commit. */
  replaced?: string[];
  /** Owner rules that stay in force with some sentences replaced by this one. */
  partlyReplaced?: string[];
  /** Rule IDs of older rules with sentences that hold again since this one was stated (ADR-1063). */
  returned?: string[];
  /** The rule's profile could not be read, so which rules it kept or replaced in part is unknown. */
  profileUnread?: true;
  /** A version changed the rule's profile alone, and what it changed could not be read. */
  changeUnread?: true;
  /** Rule IDs this owner rule's classifier listed as replaced, which stayed (issue #830). */
  kept?: string[];
  /**
   * Why each rule in `kept` stayed, by rule ID, as the store recorded it (ADR-0782); absent from a
   * commit, whose trailer names no reason, and from a store version written before the record.
   */
  keptReasons?: Record<string, string>;
  /** ADR-0561: the owner rule was retired (deleted) rather than stored. */
  retired?: true;
  /**
   * Rule lifecycle, "Deriving scope": Lervo derived where the rule applies, or kept it
   * repository-wide because the derivation was unsure.
   */
  scope?: LearnedScopeNotice;
  /** The review of standing owner rules found that all or part of the rule no longer holds. */
  review?: LearnedRuleReviewNotice;
  /** ADR-0561 freshness notice; `effect` is `refresh` or `archive`. */
  freshness?: LearnedEffectNotice;
  /**
   * ADR-0561 effect notice: a cross-checked layout, migration, or structure commit, or an effect
   * from the effect notice journal, such as provider hooks, a capability, or a replica backup.
   */
  effect?: LearnedEffectNotice;
}

export interface LearnedNotice {
  schemaVersion: 1;
  observedAt: string;
  /** The newest Lervo commit the notice covers; null when none was found. */
  throughCommit: string | null;
  counts: Record<LearnedNoticeEntry["kind"], number>;
  entries: LearnedNoticeEntry[];
  /** Older Lervo commits in the range beyond the itemized bound. */
  omittedCommits?: number;
  /** ADR-0561: the newest journal notice the notice covers; absent when it covers none. */
  noticesThrough?: string;
  /**
   * ADR-0687: the newest knowledge store version whose owner rule changes the notice covers, or
   * the one already shown; absent while the repository holds its rules or none was reported yet.
   */
  storeThrough?: number;
  /**
   * ADR-0687: the store holds the rules and could not be read, so its rules are not counted.
   * `since` is the first notice of this failure, so an owner turn is told once per failure.
   */
  storeUnread?: { reason: LearnedStoreUnread; since: string };
}

/** The newest Lervo commit an owner turn has already been shown. */
export interface LearnedNoticeCursor {
  schemaVersion: 1;
  shownThrough: string;
  shownAt: string;
  /** ADR-0561: the newest journal notice an owner turn was shown. */
  noticesShownThrough?: string;
  /** ADR-0687: the newest knowledge store version whose rule changes an owner turn was shown. */
  storeShownThrough?: number;
  /** ADR-0687: the `since` of the unread store failure an owner turn was shown. */
  storeUnreadShownSince?: string;
}

const NOTICE = "learned-notice.json";
const CURSOR = "learned-notice-cursor.json";
/** The most characters of a title a notice keeps. */
export const MAXIMUM_TITLE_CHARACTERS = 80;
const MAXIMUM_NOTICE_BYTES = 64 * 1024;
const MAXIMUM_CURSOR_BYTES = 4096;
const COMMIT = /^[a-f0-9]{40,64}$/u;
const UNREAD: readonly LearnedStoreUnread[] = ["policy_unreadable", "store_unreadable"];
const version = (value: unknown): boolean => Number.isSafeInteger(value) && (value as number) >= 0;
const KINDS = ["owner_rule", "skill", "canonical", "freshness", "effect", "updated"] as const;

const strings = (value: unknown): boolean =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

function validKeptReasons(value: Record<string, string> | undefined): boolean {
  return (
    value === undefined ||
    (typeof value === "object" &&
      value !== null &&
      !Array.isArray(value) &&
      Object.values(value).every((reason) => typeof reason === "string"))
  );
}

function validScope(scope: LearnedScopeNotice | undefined): boolean {
  return (
    scope === undefined ||
    ((scope.outcome === "derived" || scope.outcome === "unsure") &&
      strings(scope.paths) &&
      strings(scope.actions) &&
      strings(scope.reasonIds) &&
      (scope.everyReply === undefined || scope.everyReply === true))
  );
}

function validReview(review: LearnedRuleReviewNotice | undefined): boolean {
  return (
    review === undefined ||
    (LEARNED_RULE_REVIEW_OUTCOMES.includes(review?.outcome) &&
      (review.by === undefined || typeof review.by === "string"))
  );
}

function validEffect(value: LearnedEffectNotice): boolean {
  return (
    [value.effect, value.reason, value.undo, value.crossCheck?.verdict].every(
      (item) => typeof item === "string",
    ) &&
    strings(value.targets) &&
    strings(value.crossCheck.reviewers)
  );
}

function validNotice(value: unknown): value is LearnedNotice {
  const notice = value as LearnedNotice | null;
  return (
    notice?.schemaVersion === 1 &&
    typeof notice.observedAt === "string" &&
    (notice.throughCommit === null || COMMIT.test(notice.throughCommit)) &&
    KINDS.every((kind) => Number.isInteger(notice.counts?.[kind])) &&
    (notice.omittedCommits === undefined || Number.isInteger(notice.omittedCommits)) &&
    (notice.noticesThrough === undefined || Number.isFinite(Date.parse(notice.noticesThrough))) &&
    (notice.storeThrough === undefined || version(notice.storeThrough)) &&
    (notice.storeUnread === undefined ||
      (UNREAD.includes(notice.storeUnread.reason) &&
        Number.isFinite(Date.parse(notice.storeUnread.since)))) &&
    Array.isArray(notice.entries) &&
    notice.entries.length <= 16 &&
    notice.entries.every(
      (entry) =>
        KINDS.includes(entry?.kind) &&
        typeof entry.path === "string" &&
        (entry.title === null || typeof entry.title === "string") &&
        Array.isArray(entry.links) &&
        entry.links.every((link) => typeof link === "string") &&
        (entry.replaced === undefined ||
          (Array.isArray(entry.replaced) &&
            entry.replaced.every((path) => typeof path === "string"))) &&
        (entry.partlyReplaced === undefined ||
          (Array.isArray(entry.partlyReplaced) &&
            entry.partlyReplaced.every((path) => typeof path === "string"))) &&
        (entry.returned === undefined ||
          (Array.isArray(entry.returned) &&
            entry.returned.every((id) => typeof id === "string"))) &&
        (entry.textUnread === undefined || entry.textUnread === true) &&
        (entry.profileUnread === undefined || entry.profileUnread === true) &&
        (entry.changeUnread === undefined || entry.changeUnread === true) &&
        (entry.kept === undefined ||
          (Array.isArray(entry.kept) && entry.kept.every((id) => typeof id === "string"))) &&
        validKeptReasons(entry.keptReasons) &&
        (entry.retired === undefined || entry.retired === true) &&
        validScope(entry.scope) &&
        validReview(entry.review) &&
        (entry.freshness === undefined ||
          ((entry.freshness.effect === "refresh" || entry.freshness.effect === "archive") &&
            validEffect(entry.freshness))) &&
        (entry.effect === undefined || validEffect(entry.effect)),
    )
  );
}

export async function readLearnedNotice(root: string): Promise<LearnedNotice | null> {
  const value = await readPrivateStateView(root, NOTICE, MAXIMUM_NOTICE_BYTES);
  return validNotice(value) ? value : null;
}

export async function writeLearnedNotice(root: string, notice: LearnedNotice): Promise<void> {
  await writePrivateStateView(root, NOTICE, notice, MAXIMUM_NOTICE_BYTES);
}

function validCursor(value: unknown): value is LearnedNoticeCursor {
  const cursor = value as LearnedNoticeCursor | null;
  return (
    cursor?.schemaVersion === 1 &&
    COMMIT.test(cursor.shownThrough ?? "") &&
    (cursor.noticesShownThrough === undefined ||
      Number.isFinite(Date.parse(cursor.noticesShownThrough))) &&
    (cursor.storeShownThrough === undefined || version(cursor.storeShownThrough)) &&
    (cursor.storeUnreadShownSince === undefined ||
      Number.isFinite(Date.parse(cursor.storeUnreadShownSince)))
  );
}

/**
 * Null before the first shown notice. Nothing else holds how far the owner was shown, and a first
 * run looks back 24 hours only, so a cursor that does not read is moved aside, never written over.
 */
export async function readLearnedNoticeCursor(root: string): Promise<LearnedNoticeCursor | null> {
  return (await readPrivateRecord(
    root,
    PRIVATE_STATE_DIRECTORY,
    CURSOR,
    MAXIMUM_CURSOR_BYTES,
    validCursor,
  )) as LearnedNoticeCursor | null;
}

/** What an owner turn that shows a notice moves the cursor to. */
export interface LearnedNoticeShown {
  throughCommit: string;
  noticesThrough?: string;
  storeThrough?: number;
  storeUnreadSince?: string;
}

/**
 * ADR-0549: what showing the prepared notice would move the cursor to, or null when an owner turn
 * was already shown everything it covers.
 */
export function unshownLearnedNotice(
  notice: LearnedNotice,
  cursor: LearnedNoticeCursor | null,
): LearnedNoticeShown | null {
  if (notice.throughCommit === null) return null;
  // ADR-0561: a journal notice newer than the last shown one is new even without a new commit.
  const newNotices =
    notice.noticesThrough !== undefined &&
    (cursor?.noticesShownThrough === undefined ||
      Date.parse(notice.noticesThrough) > Date.parse(cursor.noticesShownThrough));
  // ADR-0687: so is a store rule change newer than the last shown, and a store failure not yet
  // shown; a failure that persists is told once, and again only when it starts anew.
  const newStoreRules =
    notice.storeThrough !== undefined &&
    (cursor?.storeShownThrough === undefined || notice.storeThrough > cursor.storeShownThrough);
  const newUnread =
    notice.storeUnread !== undefined && notice.storeUnread.since !== cursor?.storeUnreadShownSince;
  if (notice.throughCommit === cursor?.shownThrough && !newNotices && !newStoreRules && !newUnread)
    return null;
  return {
    throughCommit: notice.throughCommit,
    ...(notice.noticesThrough === undefined ? {} : { noticesThrough: notice.noticesThrough }),
    ...(notice.storeThrough === undefined ? {} : { storeThrough: notice.storeThrough }),
    ...(notice.storeUnread === undefined ? {} : { storeUnreadSince: notice.storeUnread.since }),
  };
}

export async function writeLearnedNoticeCursor(
  root: string,
  shown: LearnedNoticeShown,
  shownAt: string,
): Promise<void> {
  const cursor: LearnedNoticeCursor = {
    schemaVersion: 1,
    shownThrough: shown.throughCommit,
    shownAt,
    ...(shown.noticesThrough === undefined ? {} : { noticesShownThrough: shown.noticesThrough }),
    ...(shown.storeThrough === undefined ? {} : { storeShownThrough: shown.storeThrough }),
    ...(shown.storeUnreadSince === undefined
      ? {}
      : { storeUnreadShownSince: shown.storeUnreadSince }),
  };
  await writePrivateRecord(root, PRIVATE_STATE_DIRECTORY, CURSOR, cursor, MAXIMUM_CURSOR_BYTES);
}

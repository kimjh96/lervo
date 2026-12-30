// ADR-0854: what one provider session's words were judged to have broken after they were shown,
// and what was sent back for it. A provider shows the agent's words before any hook runs, so the
// first point that can act on a break found in them is the session's next tool call. Every
// judgment of the session's words, of any owner rule, comes here the same way: the line check at a
// tool call, a `Stop`'s judgment of its turn, and the resident's later judgment of a turn whose
// check did not finish in time. This module is the record's shape and the pure decisions on it;
// `owner-rule-send-back-store.ts` keeps it.
import { createHash } from "node:crypto";

import { TURN_PROMISE_REQUIREMENT_ID } from "@lervo/repository-knowledge";

/** Where a judgment of the words came from. */
export type RuleSendBackSource = "line_check" | "turn_judgment";

/**
 * What became of a send-back by the session's first judged words after it was delivered: `kept`
 * when they did not break its rule again, `broken_again` when they did. `pending` until then; a
 * session whose words after the denied call no judgment read leaves it pending, never kept.
 */
export type RuleSendBackOutcome = "pending" | "kept" | "broken_again";

/** The part of a judged turn a send-back came from: its own words, or those after its hold. */
export type RuleSendBackTurnPart = "turn" | "after_hold";

/** The records a promise was judged against, by which a record opened since is told (ADR-1118). */
export interface PromiseWork {
  /** Whose records they are. */
  agentId: string;
  /** When the turn that promised ended: a record closed since then still covers its promise. */
  endedAt: string;
  /** The sequence of the last work change in the store when the records were read. */
  through: number;
}

/** Why a promise was not asked again, though its agent was brought a record since (ADR-1118). */
export const PROMISE_UNASKED_REASONS = [
  /** The store cannot tell its last work change. */
  "work_unreadable",
  /** The transcript of the message that promised could not be read. */
  "transcript_unreadable",
  /** The transcript no longer shows the message. */
  "message_not_shown",
  /** The provider gave no answer, or none within its contract. */
  "check_unanswered",
  /** The check stopped on an error after it took the promise. */
  "check_failed",
] as const;
export type PromiseUnaskedReason = (typeof PROMISE_UNASKED_REASONS)[number];

/** What a send-back of promises keeps, so they are asked again before a call is denied for them. */
export interface SentBackPromise extends PromiseWork {
  /** Every promise of the message the last check found no record for; `quote` is the first. */
  quotes: string[];
  /** How many checks took them so far; absent for none. */
  checks?: number;
  /** When a check with the records opened since began; absent when none runs. */
  asking?: string;
  /** Why that check gave no answer, so whether a record covers them now is unknown. */
  unasked?: PromiseUnaskedReason;
}

export interface RuleSendBack {
  id: string;
  source: RuleSendBackSource;
  ruleId: string;
  /** The rule's text, at most {@link SEND_BACK_RULE_CHARACTERS} characters. */
  rule: string;
  /** The words that broke it, as the judgment quoted them. */
  quote: string;
  /** Where those words start in the transcript, in bytes; absent when it did not hold them yet. */
  at?: number;
  /** The transcript stretch the judgment read; null when the judgment knew none. */
  path: string | null;
  range: { start: number; end: number } | null;
  /** The turn judgment entry and part it was recorded on, when a turn judgment found it. */
  turn?: { key: string; part: RuleSendBackTurnPart };
  foundAt: string;
  /** When a tool call was denied for it, and the transcript's size then. */
  deliveredAt?: string;
  deliveredOffset?: number;
  /**
   * When a delivery found that the owner had ended its rule (ADR-0955), so no call is denied for
   * it. A Lervo from before this field may still deliver it after; then it counts as delivered.
   */
  endedAt?: string;
  /** Kept for a break of Lervo's promise requirement; absent when the judgment knew no records. */
  promise?: SentBackPromise;
  /** When a record opened since was found to cover every promise, so no call is denied for them. */
  coveredAt?: string;
  outcome: RuleSendBackOutcome;
  settledAt?: string;
}

/** How many retold messages the finished line checks of a session read. */
export interface RetoldCount {
  messages: number;
  /** The record is older than the count: how many came before it is unknown and stays so. */
  earlierNotCounted: boolean;
}

/**
 * One session's record: how far the line check read, the check in flight, the stretches no check
 * read, and every send-back, oldest first.
 */
export interface RuleSendBackRecord {
  provider: "claude" | "codex";
  /** The transcript the line check reads; null until it read one. */
  transcriptPath: string | null;
  /** The transcript size through which the line check read the words, at a line's end. */
  checkedTo: number;
  /** The check in flight: the stretch it reads and when it claimed it. */
  checking?: { start: number; end: number; since: string };
  /**
   * Stretches whose words no line check judged: longer than one check reads, or a judgment that
   * did not finish. The session's `Stop` still judges its turn; these say what the line missed.
   */
  unchecked: { stretches: number; bytes: number };
  /**
   * Messages of the agent the transcript holds only in the provider's words, which neither a line
   * check nor a `Stop` judges. Absent in a record no check has counted in yet: unknown, not zero.
   */
  retold?: RetoldCount;
  sendBacks: RuleSendBack[];
  updatedAt: string;
}

/** How much of a rule's text a send-back keeps and a denial quotes. */
export const SEND_BACK_RULE_CHARACTERS = 600;
/** The most send-backs one denial carries; the rest go with the next call. */
export const SEND_BACKS_PER_DENIAL = 3;
/** Send-backs a session keeps, newest last. */
export const MAXIMUM_SEND_BACKS = 64;

/** A violation a judgment confirmed, as a send-back reads it, with its words' place when known. */
export interface JudgedViolation {
  ruleId: string;
  quote: string;
  at?: number;
}

/** One judgment of a stretch of the session's words. */
export interface JudgedWords {
  source: RuleSendBackSource;
  path: string | null;
  range: { start: number; end: number } | null;
  turn?: { key: string; part: RuleSendBackTurnPart };
  /**
   * Where the lines it read start, and where each message it judged starts; null for a message
   * the transcript did not hold yet, which came after every line read. Absent when it read no
   * transcript lines.
   */
  places?: { from: number; messages: readonly (number | null)[] };
  /** The rules the judgment finished, each with its text; a rule left unchecked is absent. */
  subjects: ReadonlyMap<string, string>;
  /** Every violation it confirmed, which settles what was sent back before. */
  violations: readonly JudgedViolation[];
  /** Of those, the ones to send back; a hold already told the agent of the rest. */
  send: readonly JudgedViolation[];
  /** The promises it confirmed and the records it read for them; absent when it judged none. */
  promise?: PromiseWork & { quotes: string[] };
  /** Whether the stretch held any of the agent's words. */
  words: boolean;
  now: Date;
}

export function emptySendBackRecord(provider: "claude" | "codex", now: Date): RuleSendBackRecord {
  return {
    provider,
    transcriptPath: null,
    checkedTo: 0,
    unchecked: { stretches: 0, bytes: 0 },
    retold: { messages: 0, earlierNotCounted: false },
    sendBacks: [],
    updatedAt: now.toISOString(),
  };
}

/** A break, found by a judgment of the words `where`, as a send-back is matched against it. */
type FoundBreak = { ruleId: string; at?: number | undefined };
type FoundWhere = {
  path?: string | null | undefined;
  turn?: { key: string; part: RuleSendBackTurnPart } | undefined;
};

/** Whether `item` and the break have places in the same transcript, or null when either has none. */
function samePlaces(item: RuleSendBack, violation: FoundBreak, where: FoundWhere): boolean | null {
  if (item.at === undefined || violation.at === undefined) return null;
  return item.path !== null && item.path === where.path;
}

/**
 * Whether `item` carries `violation` now: it names the same break, or it reached the agent after
 * the break was written, so the agent heard of the rule since. When both places are known, that is
 * the same rule in the same transcript at the same place, or at a place before its delivery. When
 * either place is not known, it is the same turn part; words of no known place and no turn are
 * carried by nothing, so a break may be told twice, never not at all. A `Stop` holds what no
 * send-back carries: one not yet delivered reaches the agent only at its next tool call, which
 * comes after the turn ends, so it never stands in for the hold of a later break. One whose rule
 * the owner ended still carries its own break, which is told no more.
 */
export function sendBackCarries(
  item: RuleSendBack,
  violation: FoundBreak,
  where: FoundWhere,
): boolean {
  if (item.ruleId !== violation.ruleId) return false;
  const placed = samePlaces(item, violation, where);
  if (placed !== null) {
    const { at } = violation;
    const delivered = item.deliveredOffset;
    return (
      placed && at !== undefined && (item.at === at || (delivered !== undefined && at < delivered))
    );
  }
  const turn = where.turn;
  return turn !== undefined && item.turn?.key === turn.key && item.turn.part === turn.part;
}

/**
 * Whether a later call may still be denied for `item`: none was, its rule is not ended, and no
 * record was found to cover its promises.
 */
export const awaitsDelivery = (item: RuleSendBack): boolean =>
  item.deliveredAt === undefined && item.endedAt === undefined && item.coveredAt === undefined;

/**
 * Whether recording `violation` adds nothing to `item`: `item` carries it, or `item` is not
 * delivered yet and the break is in the same transcript, so its delivery tells the agent of every
 * break of its rule written before it. One send-back tells them all; a break written after its
 * delivery is its own, in the same turn as in a later one. A send-back of promises tells only its
 * own: a record may cover them before it is delivered, and a later promise would go with them.
 */
function sendBackCovers(item: RuleSendBack, violation: FoundBreak, where: FoundWhere): boolean {
  if (sendBackCarries(item, violation, where)) return true;
  return (
    item.ruleId === violation.ruleId &&
    item.promise === undefined &&
    awaitsDelivery(item) &&
    samePlaces(item, violation, where) === true
  );
}

/** A rule's text as a send-back carries it: on one line, and cut to a bound. */
export const sendBackRuleText = (text: string) => {
  const flat = text.replace(/\s+/gu, " ").trim();
  return flat.length <= SEND_BACK_RULE_CHARACTERS
    ? flat
    : `${flat.slice(0, SEND_BACK_RULE_CHARACTERS - 1)}…`;
};

/**
 * How `judged` settles `item`, a delivered send-back still pending, or null when it does not: it
 * read `item`'s transcript from at or before the delivery, judged a message written after it, and
 * finished `item`'s rule. Its first words after the delivery are then judged, and only those
 * settle: a later judgment that starts past them never reads them. `broken_again` when it
 * confirmed the rule broken by words written after the delivery, `kept` otherwise. Words of no
 * known place were not in the transcript yet, so they came after it. A judgment that knows no
 * place of its words settles only when its whole stretch came after the delivery.
 */
function settles(item: RuleSendBack, judged: JudgedWords): RuleSendBackOutcome | null {
  const delivered = item.deliveredOffset;
  if (item.outcome !== "pending" || delivered === undefined || !judged.words) return null;
  if (item.path === null || item.path !== judged.path || !judged.subjects.has(item.ruleId))
    return null;
  const after = (at: number | null | undefined) =>
    at === null || at === undefined || at >= delivered;
  const places = judged.places;
  if (places === undefined ? (judged.range?.start ?? -1) < delivered : places.from > delivered)
    return null;
  if (places !== undefined && !places.messages.some(after)) return null;
  return judged.violations.some(
    (violation) => violation.ruleId === item.ruleId && after(violation.at),
  )
    ? "broken_again"
    : "kept";
}

/** One break's ID: its place and rule when its place is known, else the stretch and turn part. */
function sendBackId(judged: JudgedWords, violation: JudgedViolation): string {
  const where =
    violation.at === undefined
      ? `${judged.turn?.key ?? ""}\0${judged.turn?.part ?? ""}\0${judged.range?.start ?? ""}\0${judged.range?.end ?? ""}`
      : `@${violation.at}`;
  return `rsb_${createHash("sha256")
    .update(`${judged.path ?? ""}\0${where}\0${violation.ruleId}`)
    .digest("hex")
    .slice(0, 24)}`;
}

/**
 * `record` after one judgment of the session's words: each delivered send-back it settles is
 * settled, and each of `send` no send-back covers yet is added, undelivered.
 */
export function withJudgedWords(
  record: RuleSendBackRecord,
  judged: JudgedWords,
): RuleSendBackRecord {
  const at = judged.now.toISOString();
  const settled = record.sendBacks.map((item) => {
    const outcome = settles(item, judged);
    return outcome === null ? item : { ...item, outcome, settledAt: at };
  });
  const added: RuleSendBack[] = [];
  for (const violation of judged.send) {
    if ([...settled, ...added].some((item) => sendBackCovers(item, violation, judged))) continue;
    const rule = judged.subjects.get(violation.ruleId);
    if (rule === undefined) continue;
    added.push({
      id: sendBackId(judged, violation),
      source: judged.source,
      ruleId: violation.ruleId,
      rule: sendBackRuleText(rule),
      quote: violation.quote,
      ...(violation.at === undefined ? {} : { at: violation.at }),
      path: judged.path,
      range: judged.range,
      ...(judged.turn === undefined ? {} : { turn: judged.turn }),
      foundAt: at,
      ...(judged.promise === undefined || violation.ruleId !== TURN_PROMISE_REQUIREMENT_ID
        ? {}
        : { promise: judged.promise }),
      outcome: "pending",
    });
  }
  return {
    ...record,
    sendBacks: [...settled, ...added].slice(-MAXIMUM_SEND_BACKS),
    updatedAt: at,
  };
}

/**
 * The oldest undelivered send-backs of rules the owner has not `ended`, at most
 * {@link SEND_BACKS_PER_DENIAL}, marked delivered at `now` and at the transcript size `offset`,
 * with the record that marks them. Every undelivered one of an ended rule is marked ended in the
 * same record, so it takes no place from another, as one that `waits` for its promises to be asked
 * again takes none; `record` comes back as it was when nothing is.
 */
export function takeUndelivered(
  record: RuleSendBackRecord,
  now: Date,
  offset: number,
  ended: (ruleId: string) => boolean,
  waits: (item: RuleSendBack) => boolean = () => false,
): { record: RuleSendBackRecord; taken: RuleSendBack[] } {
  const undelivered = record.sendBacks.filter((item) => awaitsDelivery(item) && !waits(item));
  if (undelivered.length === 0) return { record, taken: [] };
  const over = new Set(undelivered.filter((item) => ended(item.ruleId)).map((item) => item.id));
  const ids = new Set(
    undelivered
      .filter((item) => !over.has(item.id))
      .slice(0, SEND_BACKS_PER_DENIAL)
      .map((item) => item.id),
  );
  const at = now.toISOString();
  const sendBacks = record.sendBacks.map((item) => {
    if (over.has(item.id)) return { ...item, endedAt: at };
    return ids.has(item.id) ? { ...item, deliveredAt: at, deliveredOffset: offset } : item;
  });
  return {
    record: { ...record, sendBacks, updatedAt: at },
    taken: sendBacks.filter((item) => ids.has(item.id)),
  };
}

/** The rules of the send-backs a later call may still be denied for; empty for no record. */
export const undeliveredRuleIds = (record: RuleSendBackRecord | null): string[] => [
  ...new Set((record?.sendBacks ?? []).filter(awaitsDelivery).map((item) => item.ruleId)),
];

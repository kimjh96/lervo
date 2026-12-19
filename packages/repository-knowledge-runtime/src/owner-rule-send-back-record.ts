// ADR-0854: what one provider session's words were judged to have broken after they were shown,
// and what was sent back for it. A provider shows the agent's words before any hook runs, so the
// first point that can act on a break found in them is the session's next tool call. Every
// judgment of the session's words, of any owner rule, comes here the same way: the line check at a
// tool call, a `Stop`'s judgment of its turn, and the resident's later judgment of a turn whose
// check did not finish in time. This module is the record's shape and the pure decisions on it;
// `owner-rule-send-back-store.ts` keeps it.
import { createHash } from "node:crypto";

/** Where a judgment of the words came from. */
export type RuleSendBackSource = "line_check" | "turn_judgment";

/**
 * What became of a send-back by the session's next judged words after it was delivered: `kept`
 * when they did not break its rule again, `broken_again` when they did. `pending` until then; a
 * session that wrote no judged words after the denied call leaves it pending, never kept.
 */
export type RuleSendBackOutcome = "pending" | "kept" | "broken_again";

/** The part of a judged turn a send-back came from: its own words, or those after its hold. */
export type RuleSendBackTurnPart = "turn" | "after_hold";

export interface RuleSendBack {
  id: string;
  source: RuleSendBackSource;
  ruleId: string;
  /** The rule's text, at most {@link SEND_BACK_RULE_CHARACTERS} characters. */
  rule: string;
  /** The words that broke it, as the judgment quoted them. */
  quote: string;
  /** The transcript stretch the judgment read; null when the judgment knew none. */
  path: string | null;
  range: { start: number; end: number } | null;
  /** The turn judgment entry and part it was recorded on, when a turn judgment found it. */
  turn?: { key: string; part: RuleSendBackTurnPart };
  foundAt: string;
  /** When a tool call was denied for it, and the transcript's size then. */
  deliveredAt?: string;
  deliveredOffset?: number;
  outcome: RuleSendBackOutcome;
  settledAt?: string;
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
  sendBacks: RuleSendBack[];
  updatedAt: string;
}

/** How much of a rule's text a send-back keeps and a denial quotes. */
export const SEND_BACK_RULE_CHARACTERS = 600;
/** The most send-backs one denial carries; the rest go with the next call. */
export const SEND_BACKS_PER_DENIAL = 3;
/** Send-backs a session keeps, newest last. */
export const MAXIMUM_SEND_BACKS = 64;

/** A violation a judgment confirmed, as a send-back reads it. */
export interface JudgedViolation {
  ruleId: string;
  quote: string;
}

/** One judgment of a stretch of the session's words. */
export interface JudgedWords {
  source: RuleSendBackSource;
  path: string | null;
  range: { start: number; end: number } | null;
  turn?: { key: string; part: RuleSendBackTurnPart };
  /** The rules the judgment finished, each with its text; a rule left unchecked is absent. */
  subjects: ReadonlyMap<string, string>;
  /** Every violation it confirmed, which settles what was sent back before. */
  violations: readonly JudgedViolation[];
  /** Of those, the ones to send back; a hold already told the agent of the rest. */
  send: readonly JudgedViolation[];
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
    sendBacks: [],
    updatedAt: now.toISOString(),
  };
}

type Range = { start: number; end: number } | null | undefined;
const overlaps = (left: Range, right: Range) =>
  left !== null && left !== undefined && right !== null && right !== undefined
    ? left.start < right.end && right.start < left.end
    : false;

/**
 * Whether `item` already covers a break of `ruleId` in the stretch `at`: the same rule, sent back
 * from the same turn part, or from words that overlap the same transcript stretch. One break is
 * sent back once, whichever judgment found it first.
 */
export function sendBackCovers(
  item: RuleSendBack,
  ruleId: string,
  at: {
    path?: string | null | undefined;
    range?: Range;
    turn?: { key: string; part: RuleSendBackTurnPart } | undefined;
  },
): boolean {
  if (item.ruleId !== ruleId) return false;
  if (at.turn !== undefined && item.turn?.key === at.turn.key && item.turn.part === at.turn.part)
    return true;
  return item.path !== null && item.path === at.path && overlaps(item.range, at.range);
}

const quoted = (text: string) => {
  const flat = text.replace(/\s+/gu, " ").trim();
  return flat.length <= SEND_BACK_RULE_CHARACTERS
    ? flat
    : `${flat.slice(0, SEND_BACK_RULE_CHARACTERS - 1)}…`;
};

/**
 * `record` after one judgment of the session's words. Each delivered send-back still pending is
 * settled by judged words that all came after its delivery, of its own transcript, when the
 * judgment finished its rule: `broken_again` when it confirmed that rule broken, `kept` otherwise.
 * Each of `send` no send-back covers yet is added, undelivered.
 */
export function withJudgedWords(
  record: RuleSendBackRecord,
  judged: JudgedWords,
): RuleSendBackRecord {
  const at = judged.now.toISOString();
  const broken = new Set(judged.violations.map((violation) => violation.ruleId));
  const settled = record.sendBacks.map((item) =>
    item.outcome !== "pending" ||
    item.deliveredOffset === undefined ||
    !judged.words ||
    item.path === null ||
    item.path !== judged.path ||
    judged.range === null ||
    item.deliveredOffset > judged.range.start ||
    !judged.subjects.has(item.ruleId)
      ? item
      : {
          ...item,
          outcome: broken.has(item.ruleId) ? ("broken_again" as const) : ("kept" as const),
          settledAt: at,
        },
  );
  const added: RuleSendBack[] = [];
  for (const violation of judged.send) {
    if ([...settled, ...added].some((item) => sendBackCovers(item, violation.ruleId, judged)))
      continue;
    const rule = judged.subjects.get(violation.ruleId);
    if (rule === undefined) continue;
    added.push({
      // The stretch and the rule name it: one break of one session's words is sent back once.
      id: `rsb_${createHash("sha256")
        .update(
          `${judged.path ?? ""}\0${judged.turn?.key ?? ""}\0${judged.turn?.part ?? ""}\0${judged.range?.start ?? ""}\0${judged.range?.end ?? ""}\0${violation.ruleId}`,
        )
        .digest("hex")
        .slice(0, 24)}`,
      source: judged.source,
      ruleId: violation.ruleId,
      rule: quoted(rule),
      quote: violation.quote,
      path: judged.path,
      range: judged.range,
      ...(judged.turn === undefined ? {} : { turn: judged.turn }),
      foundAt: at,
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
 * The oldest undelivered send-backs, at most {@link SEND_BACKS_PER_DENIAL}, marked delivered at
 * `now` and at the transcript size `offset`, with the record that marks them.
 */
export function takeUndelivered(
  record: RuleSendBackRecord,
  now: Date,
  offset: number,
): { record: RuleSendBackRecord; taken: RuleSendBack[] } {
  const ids = new Set(
    record.sendBacks
      .filter((item) => item.deliveredAt === undefined)
      .slice(0, SEND_BACKS_PER_DENIAL)
      .map((item) => item.id),
  );
  if (ids.size === 0) return { record, taken: [] };
  const deliveredAt = now.toISOString();
  const sendBacks = record.sendBacks.map((item) =>
    ids.has(item.id) ? { ...item, deliveredAt, deliveredOffset: offset } : item,
  );
  return {
    record: { ...record, sendBacks, updatedAt: deliveredAt },
    taken: sendBacks.filter((item) => ids.has(item.id)),
  };
}

/** Whether the session has a send-back no call was denied for yet. */
export const hasUndelivered = (record: RuleSendBackRecord | null): boolean =>
  record?.sendBacks.some((item) => item.deliveredAt === undefined) === true;

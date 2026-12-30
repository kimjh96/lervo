// ADR-0945: how often each owner rule's breaks were sent back in a period, and what followed. A
// break goes back by one of two paths: a first `Stop` that keeps the turn open (ADR-0738), or a
// denied tool call (ADR-0854). The attention report and the day report count both through this
// module, so they never show one path as all there is. What no judgment settled is not known,
// never put right.
import {
  MAXIMUM_SEND_BACKS,
  type RuleSendBack,
  type RuleSendBackRecord,
} from "./owner-rule-send-back-record.js";
import { MAXIMUM_SEND_BACK_SESSIONS } from "./owner-rule-send-back-store.js";
import type {
  TurnJudgmentAfterHold,
  TurnJudgmentEntry,
  TurnJudgmentViolation,
} from "./owner-rule-turn-judgments.js";
import { brokenAgainRule, correctedRule, heldCorrection } from "./turn-judgment-correction.js";

/**
 * What became of a send-back: not yet delivered, never to be since the owner ended its rule
 * (ADR-0955) or a record was found to cover its promises (ADR-1118), or delivered and what followed.
 */
export type SendBackState = "undelivered" | "rule_ended" | "covered" | RuleSendBack["outcome"];

export function sendBackState(item: RuleSendBack): SendBackState {
  if (item.deliveredAt !== undefined) return item.outcome;
  if (item.endedAt !== undefined) return "rule_ended";
  return item.coveredAt === undefined ? "undelivered" : "covered";
}

/** Turns a `Stop` kept open for the rule, as its hold recorded, and what they wrote after. */
export interface HeldRuleCounts {
  sentBack: number;
  putRight: number;
  brokenAgain: number;
  /** No judgment has reached what the turn wrote after. */
  notKnown: number;
  /**
   * Turns that broke the rule and were held, whose entry does not say for which rules; not in
   * `sentBack`, since the rule may have gone back at a tool call instead.
   */
  unnamed: number;
}

/** Breaks sent back at the session's next tool call, and what its next judged words did. */
export interface NextCallRuleCounts {
  /** Delivered with a denied call: `putRight`, `brokenAgain`, and `notKnown` add up to it. */
  sentBack: number;
  putRight: number;
  brokenAgain: number;
  /** Delivered, and no judgment has read the session's words since. */
  notKnown: number;
  /** Recorded and not yet delivered, since the session made no tool call after; not sent back. */
  undelivered: number;
  /** Not sent back, since the owner had ended the rule by then; in none of the counts above. */
  ruleEnded: number;
  /** Not sent back, since a record opened after the judgment covers it; in none of the counts above. */
  covered: number;
  /** Of all these, breaks only the line check found, so no turn judgment counts them. */
  foundOnlyByLineCheck: number;
}

/** A session's agent, null when no Lervo agent ran it; `unknown` when no turn entry says. */
export type SendBackAgent = { status: "known"; agentId: string | null } | { status: "unknown" };

export interface RuleSendBackRow {
  agent: SendBackAgent;
  ruleId: string;
  held: HeldRuleCounts;
  nextCall: NextCallRuleCounts;
  /** The next-call breaks' times, oldest first, and the newest one's words. */
  foundAt: string[];
  newestQuote: string | null;
}

export interface RuleSendBackCounts {
  rows: RuleSendBackRow[];
  /** Session records that could not be read, whose send-backs no row holds. */
  unreadable: number;
  /** Whether a bound on the records may have dropped send-backs of the period. */
  mayBeCut: boolean;
}

/** The send-back records of a period, as `readSendBackRecords` reads them. */
export interface SendBackRead {
  records: readonly RuleSendBackRecord[];
  unreadable: number;
}

/** A stretch of time; without `to`, through the newest record. */
export interface SendBackPeriod {
  from: Date;
  to?: Date;
}

const inPeriod = (at: string, { from, to }: SendBackPeriod) => {
  const time = Date.parse(at);
  return time >= from.getTime() && (to === undefined || time < to.getTime());
};

/** Finds the agent of a send-back by its turn's entry, else by the one agent of its transcript. */
function agentOf(entries: readonly TurnJudgmentEntry[]): (item: RuleSendBack) => SendBackAgent {
  const byTurn = new Map(entries.map((entry) => [entry.turnKey, entry.agentId]));
  const byPath = new Map<string, Set<string | null>>();
  for (const { transcript, agentId } of entries) {
    if (transcript === null) continue;
    byPath.set(transcript.path, (byPath.get(transcript.path) ?? new Set()).add(agentId));
  }
  return (item) => {
    const own = item.turn === undefined ? undefined : byTurn.get(item.turn.key);
    if (own !== undefined) return { status: "known", agentId: own };
    const agents = [...((item.path === null ? undefined : byPath.get(item.path)) ?? [])];
    return agents.length === 1 ? { status: "known", agentId: agents[0]! } : { status: "unknown" };
  };
}

/** The rules one hold named in one entry, and what the holding turn wrote after. */
interface NamedHold {
  ruleIds: Set<string>;
  correction: TurnJudgmentAfterHold | undefined;
}

/**
 * The holds that named what `entry` records, and the rules it may have been held for without
 * saying so. The first `Stop` may name the entry's own violations and a later one what it wrote
 * after (ADR-0753); a single hold that named both counts each rule once. A mark written before
 * holds recorded their rules says none, and nothing else tells them: the send-back records are
 * bounded and may not read, so a missing one never means that a rule held the turn.
 */
function holdsOf(
  entry: TurnJudgmentEntry,
  byTurn: ReadonlyMap<string, TurnJudgmentEntry>,
): { named: NamedHold[]; unnamed: Set<string> } {
  const named = new Map<string, NamedHold>();
  const unnamed = new Set<string>();
  const take = (
    holder: string,
    heldFor: readonly string[] | undefined,
    violations: readonly TurnJudgmentViolation[],
    correction: TurnJudgmentAfterHold | undefined,
  ) => {
    if (heldFor === undefined) {
      for (const { ruleId } of violations) unnamed.add(ruleId);
      return;
    }
    const hold = named.get(holder) ?? { ruleIds: new Set<string>(), correction };
    for (const ruleId of heldFor) hold.ruleIds.add(ruleId);
    named.set(holder, hold);
  };
  if (entry.held === true)
    take(
      entry.heldBy ?? entry.turnKey,
      entry.heldFor,
      entry.violations,
      heldCorrection(entry, byTurn),
    );
  const after = entry.afterHold;
  if (after?.heldBy !== undefined)
    take(after.heldBy, after.heldFor, after.violations, byTurn.get(after.heldBy)?.afterHold);
  return { named: [...named.values()], unnamed };
}

/** Whether a turn judgment confirmed the same break: its rule at its place in the transcript. */
function judgedBreaks(entries: readonly TurnJudgmentEntry[]): (item: RuleSendBack) => boolean {
  const places = new Set<string>();
  const key = (path: string, at: number, ruleId: string) => `${path}\0${at}\0${ruleId}`;
  for (const entry of entries)
    for (const part of [entry, entry.afterHold]) {
      const path = (part?.transcript ?? entry.transcript)?.path;
      if (path === undefined) continue;
      for (const { at, ruleId } of part?.violations ?? [])
        if (at !== undefined) places.add(key(path, at, ruleId));
    }
  return (item) =>
    item.path !== null && item.at !== undefined && places.has(key(item.path, item.at, item.ruleId));
}

/**
 * Whether the bounds on what is kept may have dropped a send-back of the period: a session at its
 * bound whose oldest one was found after the period began, or as many sessions changed since as
 * are kept.
 */
function mayBeCut(read: SendBackRead, from: Date): boolean {
  return (
    read.records.length + read.unreadable >= MAXIMUM_SEND_BACK_SESSIONS ||
    read.records.some(
      ({ sendBacks }) =>
        sendBacks.length >= MAXIMUM_SEND_BACKS &&
        Date.parse(sendBacks[0]!.foundAt) > from.getTime(),
    )
  );
}

/**
 * The period's send-backs per agent and rule. `entries` is the whole judgment record: a hold is of
 * the period when its turn ended in it, and what followed may be judged on a later turn. `read`
 * holds every record changed since the period began.
 */
export function ruleSendBackCounts(
  read: SendBackRead,
  entries: readonly TurnJudgmentEntry[],
  period: SendBackPeriod,
): RuleSendBackCounts {
  const rows = new Map<string, RuleSendBackRow>();
  const row = (agent: SendBackAgent, ruleId: string): RuleSendBackRow => {
    const key = `${agent.status === "known" ? `=${agent.agentId ?? ""}` : "?"}\0${ruleId}`;
    const found = rows.get(key) ?? {
      agent,
      ruleId,
      held: { sentBack: 0, putRight: 0, brokenAgain: 0, notKnown: 0, unnamed: 0 },
      nextCall: {
        sentBack: 0,
        putRight: 0,
        brokenAgain: 0,
        notKnown: 0,
        undelivered: 0,
        ruleEnded: 0,
        covered: 0,
        foundOnlyByLineCheck: 0,
      },
      foundAt: [],
      newestQuote: null,
    };
    rows.set(key, found);
    return found;
  };
  const items = read.records.flatMap((record) => record.sendBacks);
  const byTurn = new Map(entries.map((entry) => [entry.turnKey, entry]));
  for (const entry of entries) {
    if (!inPeriod(entry.at, period)) continue;
    const { named, unnamed } = holdsOf(entry, byTurn);
    const heldOf = (ruleId: string) =>
      row({ status: "known", agentId: entry.agentId }, ruleId).held;
    for (const ruleId of unnamed) heldOf(ruleId).unnamed += 1;
    for (const { ruleIds, correction } of named)
      for (const ruleId of ruleIds) {
        const held = heldOf(ruleId);
        held.sentBack += 1;
        if (correctedRule(correction, ruleId)) held.putRight += 1;
        else if (brokenAgainRule(correction, ruleId)) held.brokenAgain += 1;
        else held.notKnown += 1;
      }
  }
  const agent = agentOf(entries);
  const judged = judgedBreaks(entries);
  const found = items
    .filter((item) => inPeriod(item.foundAt, period))
    .sort((left, right) => Date.parse(left.foundAt) - Date.parse(right.foundAt));
  for (const item of found) {
    const into = row(agent(item), item.ruleId);
    const { nextCall } = into;
    const state = sendBackState(item);
    if (state === "undelivered") nextCall.undelivered += 1;
    else if (state === "rule_ended") nextCall.ruleEnded += 1;
    else if (state === "covered") nextCall.covered += 1;
    else {
      nextCall.sentBack += 1;
      if (state === "kept") nextCall.putRight += 1;
      else if (state === "broken_again") nextCall.brokenAgain += 1;
      else nextCall.notKnown += 1;
    }
    if (item.source === "line_check" && !judged(item)) nextCall.foundOnlyByLineCheck += 1;
    into.foundAt.push(item.foundAt);
    into.newestQuote = item.quote;
  }
  return {
    rows: [...rows.values()],
    unreadable: read.unreadable,
    mayBeCut: mayBeCut(read, period.from),
  };
}

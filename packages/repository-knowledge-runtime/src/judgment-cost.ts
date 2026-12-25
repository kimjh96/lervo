// ADR-0875: a day's judgment calls and tokens per agent and turn, beside what the agent's sessions
// spent. Pure counting: a call with no recorded end or no reported tokens is unknown, a session with
// no usage record is unknown, and neither adds a zero that reads as a measurement.
import { sha256 } from "@lervo/repository-knowledge";

import type {
  JudgmentCall,
  JudgmentCallSource,
  JudgmentCallTokens,
} from "./judgment-call-record.js";
import type { TurnJudgmentEntry } from "./owner-rule-turn-judgment-entry.js";
import type { SessionUsage } from "./session-usage-reads.js";

const DAY_MS = 24 * 60 * 60 * 1000;

/** Provider calls and the tokens they reported; `unknown` calls have none, so `tokens` leaves them out. */
export interface JudgmentCallCount {
  calls: number;
  unknown: number;
  tokens: JudgmentCallTokens;
}

/** The calls one turn's words were judged with, from its line checks and both its `Stop`s. */
export interface JudgmentTurnCost extends JudgmentCallCount {
  turnKey: string;
  /** When the turn first ended. */
  at: string;
}

export interface JudgmentAgentCalls {
  bySource: Partial<Record<JudgmentCallSource, JudgmentCallCount>>;
  turns: JudgmentTurnCost[];
  /**
   * Line-check calls no recorded turn holds, such as those of a turn that has not ended. The check of
   * a commit is of no turn (ADR-0968), so its calls stand under their source alone.
   */
  withoutTurn: JudgmentCallCount;
}

/** What the agent's sessions of the day spent, sub-agents included. */
export interface JudgmentAgentUsage {
  /** Sessions with a usage record; `tokens` is theirs. */
  sessions: number;
  /** Sessions of the day with none: their tokens are unknown. */
  sessionsWithoutUsage: number;
  /** Records the provider reported in part. */
  partial: number;
  tokens: JudgmentCallTokens;
}

export interface JudgmentAgentCost {
  /** Null for sessions no turn judgment names an agent for. */
  agentId: string | null;
  /** Null when the day's calls could not be read or none was recorded. */
  calls: JudgmentAgentCalls | null;
  /**
   * Turns that ended on the day, whose judgment made a call at the turn's end, with no such call
   * recorded: their calls and tokens are unknown.
   */
  turnsWithoutRecordedCall: number;
  /** Null when the usage records could not be read. */
  usage: JudgmentAgentUsage | null;
}

const noTokens = (): JudgmentCallTokens => ({
  inputTokens: 0,
  cachedInputTokens: 0,
  outputTokens: 0,
});
const noCalls = (): JudgmentCallCount => ({ calls: 0, unknown: 0, tokens: noTokens() });

function addTokens(total: JudgmentCallTokens, tokens: JudgmentCallTokens): void {
  total.inputTokens += tokens.inputTokens;
  total.cachedInputTokens += tokens.cachedInputTokens;
  total.outputTokens += tokens.outputTokens;
}

function addCall(count: JudgmentCallCount, call: JudgmentCall): void {
  count.calls += 1;
  const tokens = call.end?.tokens ?? null;
  if (tokens === null) count.unknown += 1;
  else addTokens(count.tokens, tokens);
}

function groupedBy<T, K>(items: Iterable<T>, keyOf: (item: T) => K): Map<K, T[]> {
  const groups = new Map<K, T[]>();
  for (const item of items) {
    const group = groups.get(keyOf(item));
    if (group === undefined) groups.set(keyOf(item), [item]);
    else group.push(item);
  }
  return groups;
}

/** The digest a hosted session's usage records name, or null for an entry without its session. */
function usageDigest(entry: TurnJudgmentEntry): string | null {
  return entry.session === undefined ? null : sha256(`${entry.provider}\0${entry.session.id}`);
}

const REASONS_AFTER_A_CALL: readonly unknown[] = [
  "call_failed",
  "timeout",
  "response_invalid",
  "check_unfinished",
];

/** Whether the turn's own `Stop` made a provider call, as far as its entry shows. */
function calledAtTurnEnd(entry: TurnJudgmentEntry): boolean {
  // The resident's judgment replaces the entry's, so whether the `Stop` had called is not known.
  if (entry.judge === null || entry.rules.length === 0 || entry.residentJudgeCalls !== undefined)
    return false;
  return entry.status === "judged" || REASONS_AFTER_A_CALL.includes(entry.reason);
}

/** Finds the turn a call judged: the one it names, or the one whose words its stretch ends in. */
function turnFinder(entries: readonly TurnJudgmentEntry[]) {
  const byKey = new Map(entries.map((entry) => [entry.turnKey, entry]));
  const bySession = groupedBy(entries, (entry) => entry.sessionDigest);
  return (call: JudgmentCall): TurnJudgmentEntry | null => {
    if (call.turnKey !== null) return byKey.get(call.turnKey) ?? null;
    const end = call.wordsEnd;
    if (end === null) return null;
    const holds = (range: { start: number; end: number } | null | undefined) =>
      range != null && end > range.start && end <= range.end;
    return (
      bySession
        .get(call.sessionDigest)
        ?.find((entry) => holds(entry.transcript) || holds(entry.afterHold?.transcript)) ?? null
    );
  };
}

function agentCalls(
  calls: readonly JudgmentCall[],
  turnOf: (call: JudgmentCall) => TurnJudgmentEntry | null,
): JudgmentAgentCalls {
  const bySource: JudgmentAgentCalls["bySource"] = {};
  const turns = new Map<string, JudgmentTurnCost>();
  const withoutTurn = noCalls();
  for (const call of calls) {
    addCall((bySource[call.source] ??= noCalls()), call);
    const entry = turnOf(call);
    if (entry === null) {
      if (call.source !== "written_check") addCall(withoutTurn, call);
      continue;
    }
    const turn = turns.get(entry.turnKey) ?? { turnKey: entry.turnKey, at: entry.at, ...noCalls() };
    addCall(turn, call);
    turns.set(entry.turnKey, turn);
  }
  return {
    bySource,
    turns: [...turns.values()].sort((left, right) => (left.at < right.at ? -1 : 1)),
    withoutTurn,
  };
}

/** The day's judgment cost per agent, ordered by agent, the sessions of no known agent last. */
export function judgmentCostByAgent(input: {
  day: string;
  /** Every turn judgment kept, so a call is placed in a turn that ended the day after. */
  entries: readonly TurnJudgmentEntry[];
  /** The calls started on the day, or null when they could not be read or none was recorded. */
  calls: readonly JudgmentCall[] | null;
  /** The sessions' usage of the day, or null when it could not be read. */
  usage: readonly SessionUsage[] | null;
}): JudgmentAgentCost[] {
  const from = Date.parse(`${input.day}T00:00:00.000Z`);
  const ofDay = input.entries.filter((entry) => {
    const at = Date.parse(entry.at);
    return at >= from && at < from + DAY_MS;
  });
  const agentOf = new Map<string, string>();
  const usageDigestOf = new Map<string, string>();
  const sessionOfUsage = new Map<string, string>();
  for (const entry of input.entries) {
    if (entry.agentId !== null) agentOf.set(entry.sessionDigest, entry.agentId);
    const digest = usageDigest(entry);
    if (digest === null) continue;
    usageDigestOf.set(entry.sessionDigest, digest);
    sessionOfUsage.set(digest, entry.sessionDigest);
  }
  const agentOfSession = (session: string) => agentOf.get(session) ?? null;
  // A call whose time was over before it was made cost nothing; it still shows its turn recorded.
  const made = input.calls?.filter((call) => call.end?.status !== "not_called") ?? null;
  const recordedTurns = new Set(
    input.calls?.flatMap((call) => (call.source === "turn_end" ? [call.turnKey] : [])),
  );
  const callsByAgent = groupedBy(made ?? [], (call) => agentOfSession(call.sessionDigest));
  const usageByDigest = new Map(input.usage?.map((session) => [session.sessionDigest, session]));
  const usageByAgent = groupedBy(input.usage ?? [], (session) =>
    agentOfSession(sessionOfUsage.get(session.sessionDigest) ?? ""),
  );
  const sessionsByAgent = groupedBy(
    new Set([...ofDay, ...(made ?? [])].map((item) => item.sessionDigest)),
    agentOfSession,
  );
  const turnOf = turnFinder(input.entries);
  const agents = new Set([...sessionsByAgent.keys(), ...usageByAgent.keys()]);
  const row = (agentId: string | null): JudgmentAgentCost => {
    const usage: JudgmentAgentUsage = {
      sessions: 0,
      sessionsWithoutUsage: (sessionsByAgent.get(agentId) ?? []).filter(
        (session) => !usageByDigest.has(usageDigestOf.get(session) ?? ""),
      ).length,
      partial: 0,
      tokens: noTokens(),
    };
    for (const session of usageByAgent.get(agentId) ?? []) {
      usage.sessions += 1;
      usage.partial += session.partial;
      addTokens(usage.tokens, session.tokens);
    }
    return {
      agentId,
      calls: made === null ? null : agentCalls(callsByAgent.get(agentId) ?? [], turnOf),
      turnsWithoutRecordedCall: ofDay.filter(
        (entry) =>
          agentOfSession(entry.sessionDigest) === agentId &&
          calledAtTurnEnd(entry) &&
          !recordedTurns.has(entry.turnKey),
      ).length,
      usage: input.usage === null ? null : usage,
    };
  };
  return [...agents]
    .sort((left, right) => (left === null ? 1 : right === null ? -1 : left < right ? -1 : 1))
    .map(row);
}

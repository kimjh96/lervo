// ADR-0854: what judgments of the sessions' words sent back, as `lervo knowledge rules violations`
// shows it beside the turn judgments: each break sent back, with its rule and words, whether a
// tool call delivered it, and what the session's next judged words did; and the words no line
// check read, counted instead of passed.
import { messageText } from "@lervo/message-catalog";
import {
  sendBackState,
  type RuleSendBack,
  type SendBackRead,
  type SendBackState,
} from "@lervo/repository-knowledge-runtime";

export interface SendBackSummary {
  /** Sessions whose record changed in the period. */
  sessions: number;
  /** Session records that could not be read; their send-backs are unknown, not zero. */
  unreadable: number;
  states: Record<SendBackState, number>;
  /** Stretches of words no line check judged: too long for one read, or a judgment unfinished. */
  unchecked: { stretches: number; bytes: number };
  /** Messages no judgment was shown, since the transcript holds them only in the provider's words. */
  retold: {
    messages: number;
    /** Sessions with messages from before the count, whether or not it has begun since. */
    sessionsNotCounted: number;
  };
  sendBacks: {
    at: string;
    source: RuleSendBack["source"];
    ruleId: string;
    quote: string;
    state: SendBackState;
  }[];
}

export function sendBackSummary(read: SendBackRead, since: Date): SendBackSummary {
  const states = {
    undelivered: 0,
    rule_ended: 0,
    covered: 0,
    pending: 0,
    kept: 0,
    broken_again: 0,
  };
  const unchecked = { stretches: 0, bytes: 0 };
  const retold = { messages: 0, sessionsNotCounted: 0 };
  const sendBacks: SendBackSummary["sendBacks"] = [];
  for (const record of read.records) {
    unchecked.stretches += record.unchecked.stretches;
    unchecked.bytes += record.unchecked.bytes;
    retold.messages += record.retold?.messages ?? 0;
    if (record.retold?.earlierNotCounted ?? true) retold.sessionsNotCounted += 1;
    for (const item of record.sendBacks) {
      if (Date.parse(item.foundAt) < since.getTime()) continue;
      const state = sendBackState(item);
      states[state] += 1;
      sendBacks.push({
        at: item.foundAt,
        source: item.source,
        ruleId: item.ruleId,
        quote: item.quote,
        state,
      });
    }
  }
  sendBacks.sort((left, right) => (left.at < right.at ? -1 : left.at > right.at ? 1 : 0));
  return {
    sessions: read.records.length,
    unreadable: read.unreadable,
    states,
    unchecked,
    retold,
    sendBacks,
  };
}

const STATE_TEXT: Record<SendBackState, string> = {
  undelivered: "no tool call since",
  rule_ended: "not delivered: its rule has ended",
  covered: "not delivered: a record opened since covers it",
  pending: "delivered, no judged words since",
  kept: "kept after",
  broken_again: "broken again after",
};

/** The lines of the summary; `null` says the records are kept per session, not per agent. */
export function formatSendBackSummary(summary: SendBackSummary | null): string[] {
  if (summary === null)
    return [
      "Rule send-backs are kept per session, not per agent; run without --agent to see them.",
    ];
  const { states, unchecked, retold } = summary;
  const total = Object.values(states).reduce((sum, count) => sum + count, 0);
  const lines = [
    `Rule send-backs (ADR-0854): ${total} in ${summary.sessions} sessions: ${states.kept} kept after, ${states.broken_again} broken again after, ${states.pending} delivered with no judged words since, ${states.undelivered} not delivered: no tool call since, ${states.rule_ended} not delivered: their rule has ended, ${states.covered} not delivered: a record opened since covers them.`,
  ];
  if (summary.unreadable > 0)
    lines.push(
      `  ${summary.unreadable} session records could not be read; their send-backs are unknown.`,
    );
  if (unchecked.stretches > 0)
    lines.push(
      `  ${unchecked.stretches} stretches (${unchecked.bytes} bytes) of words were not judged at a tool call: too long for one read, or the judgment did not finish. Their turns' Stop judges them.`,
    );
  if (retold.messages > 0)
    lines.push(`  ${messageText("ownerRules.retoldMessages", { count: retold.messages })}`);
  if (retold.sessionsNotCounted > 0)
    lines.push(
      `  ${messageText("ownerRules.retoldNotCounted", { count: retold.sessionsNotCounted })}`,
    );
  for (const item of summary.sendBacks)
    lines.push(
      `  ${item.at} ${item.ruleId} (${item.source}): "${item.quote}" (${STATE_TEXT[item.state]})`,
    );
  return lines;
}

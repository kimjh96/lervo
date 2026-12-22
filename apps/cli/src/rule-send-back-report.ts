// ADR-0854: what judgments of the sessions' words sent back, as `lervo knowledge rules violations`
// shows it beside the turn judgments: each break sent back, with its rule and words, whether a
// tool call delivered it, and what the session's next judged words did; and the words no line
// check read, counted instead of passed. Beside them, what the judge of handed work found
// (ADR-0883): each assignment by outcome, one never judged counted as unchecked, and those the
// work ledger holds that no judgment took up, whatever kept it from them.
import {
  ASSIGNMENT_SCOPE_CLAIM_MS,
  type AssignmentScopeEntry,
  type RuleSendBack,
  type RuleSendBackRecord,
} from "@lervo/repository-knowledge-runtime";

/** What became of a send-back: not yet delivered, or delivered and what followed. */
export type SendBackState = "undelivered" | RuleSendBack["outcome"];

export interface SendBackSummary {
  /** Sessions whose record changed in the period. */
  sessions: number;
  /** Session records that could not be read; their send-backs are unknown, not zero. */
  unreadable: number;
  states: Record<SendBackState, number>;
  /** Stretches of words no line check judged: too long for one read, or a judgment unfinished. */
  unchecked: { stretches: number; bytes: number };
  sendBacks: {
    at: string;
    source: RuleSendBack["source"];
    ruleId: string;
    quote: string;
    state: SendBackState;
  }[];
  assignments: AssignmentScopeSummary;
}

/** What the judge of handed work found in the period. */
export interface AssignmentScopeSummary {
  outcomes: Record<AssignmentScopeEntry["result"], number>;
  /** Assignments the sessions' records let go of at their bound; their outcomes are unknown. */
  dropped: number;
  /**
   * Assignments made in the period that no session's record holds: no judgment took them up, or a
   * record let go of them. Null when the work ledger could not be read.
   */
  unseen: number | null;
  narrower: {
    at: string;
    itemId: string;
    title: string;
    quote: string;
    leftOut: string;
    delivered: boolean;
  }[];
}

/** `now` tells a judgment still running from one that never came back. */
function assignmentScopeSummary(
  records: readonly RuleSendBackRecord[],
  handedOut: readonly string[] | null,
  since: Date,
  now: Date,
): AssignmentScopeSummary {
  const summary: AssignmentScopeSummary = {
    outcomes: {
      covers: 0,
      unrelated: 0,
      not_confirmed: 0,
      narrower: 0,
      unchecked: 0,
      pending: 0,
    },
    dropped: 0,
    unseen: null,
    narrower: [],
  };
  if (handedOut !== null) {
    const taken = new Set(
      records.flatMap(({ assignments }) => assignments?.entries.map(({ itemId }) => itemId) ?? []),
    );
    summary.unseen = handedOut.filter((itemId) => !taken.has(itemId)).length;
  }
  for (const { assignments } of records) {
    summary.dropped += assignments?.dropped.count ?? 0;
    for (const entry of assignments?.entries ?? []) {
      if (Date.parse(entry.claimedAt) < since.getTime()) continue;
      const abandoned =
        entry.result === "pending" &&
        now.getTime() - Date.parse(entry.claimedAt) > ASSIGNMENT_SCOPE_CLAIM_MS;
      summary.outcomes[abandoned ? "unchecked" : entry.result] += 1;
      if (entry.result !== "narrower") continue;
      const { itemId, title, quote, leftOut, settledAt: at } = entry;
      const delivered = entry.deliveredAt !== undefined;
      summary.narrower.push({ at, itemId, title, quote, leftOut, delivered });
    }
  }
  summary.narrower.sort((left, right) => (left.at < right.at ? -1 : left.at > right.at ? 1 : 0));
  return summary;
}

const stateOf = (item: RuleSendBack): SendBackState =>
  item.deliveredAt === undefined ? "undelivered" : item.outcome;

/** `handedOut`: the assignments the work ledger holds since then; null when it could not be read. */
export function sendBackSummary(
  read: { records: readonly RuleSendBackRecord[]; unreadable: number },
  handedOut: readonly string[] | null,
  since: Date,
  now: Date,
): SendBackSummary {
  const states = { undelivered: 0, pending: 0, kept: 0, broken_again: 0 };
  const unchecked = { stretches: 0, bytes: 0 };
  const sendBacks: SendBackSummary["sendBacks"] = [];
  for (const record of read.records) {
    unchecked.stretches += record.unchecked.stretches;
    unchecked.bytes += record.unchecked.bytes;
    for (const item of record.sendBacks) {
      if (Date.parse(item.foundAt) < since.getTime()) continue;
      const state = stateOf(item);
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
    sendBacks,
    assignments: assignmentScopeSummary(read.records, handedOut, since, now),
  };
}

const STATE_TEXT: Record<SendBackState, string> = {
  undelivered: "no tool call since",
  pending: "delivered, no judged words since",
  kept: "kept after",
  broken_again: "broken again after",
};

function assignmentScopeLines({
  outcomes,
  dropped,
  unseen,
  narrower,
}: AssignmentScopeSummary): string[] {
  const total = Object.values(outcomes).reduce((sum, count) => sum + count, 0);
  const delivered = narrower.filter((item) => item.delivered).length;
  const lines = [
    `Handed work judged against the owner's words (ADR-0883): ${total}: ${outcomes.narrower} narrower (${delivered} sent back at a tool call), ${outcomes.covers} not narrower, ${outcomes.not_confirmed} not confirmed by the second answer, ${outcomes.unrelated} with no owner words about it, ${outcomes.unchecked} unchecked, ${outcomes.pending} still being judged.`,
  ];
  if (unseen === null)
    lines.push(
      "  The work ledger could not be read, so how much handed work no judgment took up is unknown.",
    );
  else if (unseen > 0)
    lines.push(
      `  ${unseen} more handed out in the period are in no session's record that could be read, so whether they are narrower is unknown: no judgment took them up yet, or the record let them go.`,
    );
  if (dropped > 0)
    lines.push(`  ${dropped} older ones left the sessions' records; their outcomes are unknown.`);
  for (const item of narrower)
    lines.push(
      `  ${item.at} ${item.itemId} "${item.title}": the owner said "${item.quote}"; leaves out: ${item.leftOut} (${item.delivered ? "sent back" : "no tool call since"})`,
    );
  return lines;
}

/** The lines of the summary; `null` says the records are kept per session, not per agent. */
export function formatSendBackSummary(summary: SendBackSummary | null): string[] {
  if (summary === null)
    return [
      "Rule send-backs are kept per session, not per agent; run without --agent to see them.",
    ];
  const { states, unchecked } = summary;
  const total = states.undelivered + states.pending + states.kept + states.broken_again;
  const lines = [
    `Rule send-backs (ADR-0854): ${total} in ${summary.sessions} sessions: ${states.kept} kept after, ${states.broken_again} broken again after, ${states.pending} delivered with no judged words since, ${states.undelivered} not delivered: no tool call since.`,
  ];
  if (summary.unreadable > 0)
    lines.push(
      `  ${summary.unreadable} session records could not be read; their send-backs are unknown.`,
    );
  if (unchecked.stretches > 0)
    lines.push(
      `  ${unchecked.stretches} stretches (${unchecked.bytes} bytes) of words were not judged at a tool call: too long for one read, or the judgment did not finish. Their turns' Stop judges them.`,
    );
  for (const item of summary.sendBacks)
    lines.push(
      `  ${item.at} ${item.ruleId} (${item.source}): "${item.quote}" (${STATE_TEXT[item.state]})`,
    );
  lines.push(...assignmentScopeLines(summary.assignments));
  return lines;
}

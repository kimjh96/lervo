// ADR-0744, "Repeats escalate, for every rule": what an agent and the owner are shown once an agent
// breaks one rule again. At the second turn in a day, the agent's every prompt carries the
// violations with their quotes. At the third, the owner's attention report names the repeat.
import { access } from "node:fs/promises";
import { basename } from "node:path";

import type { OwnerRuleRepeatedAttentionItemV1 } from "@lervo/application-contract";
import { TURN_PROMISE_REQUIREMENT_ID } from "@lervo/repository-knowledge";
import {
  ownerRuleRepeats,
  readTurnJudgmentRecord,
  type OwnerRuleRepeat,
  type OwnerRuleRepeatTurn,
  type TurnJudgmentEntry,
} from "@lervo/repository-knowledge-runtime";

import type { TerminalWorkSession } from "./terminal-work-context.js";

/** How many quotes a prompt line carries for one rule, newest first, and how long each is. */
const PROMPT_QUOTES = 3;
const PROMPT_QUOTE_CHARACTERS = 160;

const what = (ruleId: string) =>
  ruleId === TURN_PROMISE_REQUIREMENT_ID
    ? "ended a turn promising work no open work record covered"
    : `broke owner rule ${ruleId}`;

/**
 * Where a quoted turn's words are, so a reader can open them: the transcript file and the byte range
 * the judgment read, and whether the file is gone, as `gone` says; the record may name none.
 */
const whereOf = (turn: OwnerRuleRepeatTurn, gone: ReadonlySet<string>) =>
  turn.transcript === null
    ? "(no transcript recorded)"
    : `(${basename(turn.transcript.path)} bytes ${turn.transcript.start}-${turn.transcript.end}${gone.has(turn.transcript.path) ? ", file gone" : ""})`;

/**
 * Who holds the project's owner rules, as the report read it: only the store's rules are recorded
 * and raised by the third step's cycle; `null` when it could not be read.
 */
export type OwnerRuleRepeatAuthority = "store" | "repository" | null;

/** What the third step does with an owner rule's repeats, as `authority` lets it. */
const raiseText = (authority: OwnerRuleRepeatAuthority) =>
  authority === "store"
    ? ` Lervo records each turn as a violation of the rule, which raises a normal rule to required until 30 days pass without one.`
    : authority === "repository"
      ? ` The project's owner rules are still in the repository, so Lervo records no violation of the rule and raises nothing.`
      : ` Lervo could not read who holds the project's owner rules, so this report cannot say whether the rule is raised.`;

/**
 * `owner_rule_repeated` per agent and rule at the third step; each names where its newest quote is
 * and whether that transcript is gone.
 */
export async function ownerRuleRepeatedItems(
  entries: readonly TurnJudgmentEntry[],
  now: Date,
  authority: OwnerRuleRepeatAuthority,
): Promise<OwnerRuleRepeatedAttentionItemV1[]> {
  const repeats = ownerRuleRepeats(entries, now).filter((repeat) => repeat.step === 3);
  const gone = await goneTranscripts(repeats.map((repeat) => repeat.turns.at(-1)!));
  return repeats.map((repeat) => {
    const newest = repeat.turns.at(-1)!;
    const raise = repeat.ruleId === TURN_PROMISE_REQUIREMENT_ID ? "" : raiseText(authority);
    return {
      schemaVersion: 1,
      kind: "owner_rule_repeated",
      itemId: `owner_rule_repeated:${repeat.agentId}:${repeat.ruleId}`,
      state: "observed",
      actionOwner: "user",
      requiresUserAction: false,
      blocking: false,
      agentId: repeat.agentId,
      ruleId: repeat.ruleId,
      count: repeat.count,
      firstAt: repeat.turns[0]!.at,
      newestAt: newest.at,
      newestQuote: newest.quote,
      instruction: `${repeat.agentId} ${what(repeat.ruleId)} in ${repeat.count} turns of the last day, as turn judgments and their independent checks confirmed; the newest: "${newest.quote}" ${whereOf(newest, gone)}.${raise} Nothing waits on you; see \`lervo knowledge rules violations --agent ${repeat.agentId}\`.`,
    };
  });
}

/** Who reads the item: the owner, with nothing asked. */
export function ownerRuleRepeatedStep(item: OwnerRuleRepeatedAttentionItemV1) {
  return {
    actor: "owner",
    waitingSince: null,
    recommendation: `None asked: ${item.agentId} keeps breaking ${item.ruleId}; read the quotes, and restate or change the rule if it is unclear`,
    inspectCommand: `lervo knowledge rules violations --agent ${item.agentId}`,
  };
}

const clipped = (quote: string) =>
  quote.length <= PROMPT_QUOTE_CHARACTERS
    ? quote
    : `${quote.slice(0, PROMPT_QUOTE_CHARACTERS - 1)}…`;

const quotedTurns = (repeat: OwnerRuleRepeat) => repeat.turns.slice(-PROMPT_QUOTES).reverse();

/** The line one repeat adds to its agent's prompts; `gone` holds the transcripts no longer there. */
export function ownerRuleRepeatPromptLine(
  repeat: OwnerRuleRepeat,
  gone: ReadonlySet<string> = new Set(),
): string {
  const quotes = quotedTurns(repeat)
    .map((turn) => `${turn.at} "${clipped(turn.quote)}" ${whereOf(turn, gone)}`)
    .join("; ");
  const read =
    repeat.ruleId === TURN_PROMISE_REQUIREMENT_ID
      ? "Give each promise a record with `lervo work assign`."
      : `Read it with \`lervo knowledge rules show ${repeat.ruleId}\`.`;
  return `Lervo (ADR-0744): you ${what(repeat.ruleId)} in ${repeat.count} turns of the last day, as turn judgments confirmed: ${quotes}. Keep it in this turn. ${read}`;
}

/** What a prompt says when the turn judgments could not be read, so no repeat goes unsaid silently. */
export const OWNER_RULE_REPEATS_UNREAD =
  "Lervo (ADR-0744): today's turn judgments could not be read, so this prompt names none of your repeated rule violations; `lervo knowledge rules violations` reads them.";

/**
 * The second-step lines of the agent a session runs as; none for a session that is no agent's, and
 * the unread line when the record exists but could not be read.
 */
export async function ownerRuleRepeatPromptLines(
  root: string,
  workSession: TerminalWorkSession | undefined,
  now: Date,
): Promise<string[]> {
  const agent = await workSession?.agent;
  if (agent === null || agent === undefined) return [];
  const record = await readTurnJudgmentRecord(root, now);
  if (record.status === "unreadable") return [OWNER_RULE_REPEATS_UNREAD];
  const repeats = ownerRuleRepeats(record.entries, now).filter(
    (repeat) => repeat.agentId === agent.agentId && repeat.step >= 2,
  );
  const gone = await goneTranscripts(repeats.flatMap(quotedTurns));
  return repeats.map((repeat) => ownerRuleRepeatPromptLine(repeat, gone));
}

/** The quoted transcripts that can no longer be opened, so a line never points at nothing silently. */
async function goneTranscripts(turns: readonly OwnerRuleRepeatTurn[]): Promise<Set<string>> {
  const paths = new Set(
    turns.flatMap((turn) => (turn.transcript === null ? [] : [turn.transcript.path])),
  );
  const missing = await Promise.all(
    [...paths].map((path) =>
      access(path).then(
        () => null,
        () => path,
      ),
    ),
  );
  return new Set(missing.filter((path): path is string => path !== null));
}

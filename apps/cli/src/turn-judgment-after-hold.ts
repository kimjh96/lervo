// ADR-0738, "The second `Stop`": a turn its first `Stop` held ends at its second, which judges
// what the turn wrote after the first and records it beside the first judgment, never holding the
// turn again.
import { TURN_PROMISE_REQUIREMENT_ID } from "@lervo/repository-knowledge";
import type { TurnJudgmentAfterHold, TurnJudgmentEntry } from "@lervo/repository-knowledge-runtime";
import { judgedTurnEntry } from "@lervo/repository-knowledge-runtime";

import type { TurnJudgmentStopPorts } from "./turn-judgment-ports.js";
import { promiseJudged, turnPromiseWork } from "./turn-judgment-promise.js";
import { judgeTurnRange, type TurnRangeJudgment } from "./turn-judgment-run.js";
import {
  identify,
  judgeWholeTurn,
  noteUnrecorded,
  record,
  TURN_JUDGMENT_HANDLER_LIMIT_MS,
  TURN_JUDGMENT_MARGIN_MS,
  TURN_JUDGMENT_MINIMUM_MS,
  type TurnIdentity,
  type TurnJudgmentStopInput,
} from "./turn-judgment-stop.js";

/**
 * The second `Stop` of a turn its first held: it judges what the turn wrote after the first, and
 * judges again what the first read when the first did not finish. It records what it finds and
 * never holds the turn again. It never throws.
 */
export async function turnJudgmentAtReenteredStop(
  input: TurnJudgmentStopInput,
  ports: TurnJudgmentStopPorts,
): Promise<void> {
  try {
    await judgeAfterHold(input, ports);
  } catch {
    // The turn ends; an entry left pending reads as unchecked.
  }
}

/**
 * The entry the turn's first `Stop` wrote: the one with the turn's key when the turn is named by
 * its prompt. A marked turn's first `Stop` closed the marker when it recorded the turn, so its
 * second `Stop` finds no marker and names the turn otherwise. It takes the session's newest entry
 * instead, only when the judgment held that turn, its second `Stop` has not recorded yet, it reads
 * the same transcript (when it read one), and no note says a later first `Stop` of the session
 * could not record its judgment. Any other entry may be an earlier turn's, so it is never taken.
 * `named` are the earlier turns' entries the same hold named, still waiting for what the turn did
 * about them. `unreadable` when the record exists and cannot be read (ADR-0757).
 */
async function firstStopEntry(
  input: TurnJudgmentStopInput,
  ports: TurnJudgmentStopPorts,
  turn: TurnIdentity,
  now: Date,
): Promise<
  | { first: TurnJudgmentEntry; named: TurnJudgmentEntry[]; heldRules: string[] }
  | null
  | "unreadable"
> {
  const record = await ports.readRecord(input.evidenceRoot, now);
  if (record.status === "unreadable") return "unreadable";
  const entries = record.entries;
  const withNamed = (first: TurnJudgmentEntry) => ({
    first,
    named: entries.filter((item) => item.heldBy === first.turnKey && item.afterHold === undefined),
    heldRules: entries.flatMap((item) => heldRulesOf(item, first.turnKey)),
  });
  const marked = entries.find((item) => item.turnKey === turn.turnKey);
  if (marked !== undefined) return withNamed(marked);
  const newest = entries.filter((item) => item.sessionDigest === turn.sessionDigest).at(-1);
  if (newest === undefined || newest.held !== true || newest.afterHold !== undefined) return null;
  if (
    input.transcriptPath !== undefined &&
    newest.transcript !== null &&
    newest.transcript.path !== input.transcriptPath
  )
    return null;
  const notes = await ports
    .readUnrecorded(input.evidenceRoot, now, TURN_JUDGMENT_HANDLER_LIMIT_MS * 60)
    .catch(() => null);
  if (
    notes === null ||
    notes.some((note) => note.sessionDigest === turn.sessionDigest && note.at > newest.at)
  )
    return null;
  return withNamed(newest);
}

const violatedRules = (entry: TurnJudgmentEntry) =>
  new Set(entry.violations.map((violation) => violation.ruleId));

/**
 * The rules of what the hold of `holder` named in `entry`: its violations when the hold marked
 * it, and those of its `afterHold` when the hold marked that (ADR-0753). The holding turn's own
 * `afterHold` speaks for an entry that already had one, so these are judged with its rules.
 */
const heldRulesOf = (entry: TurnJudgmentEntry, holder: string): string[] => [
  ...(entry.heldBy === holder ? violatedRules(entry) : []),
  ...(entry.afterHold?.heldBy === holder
    ? entry.afterHold.violations.map((violation) => violation.ruleId)
    : []),
];

/**
 * What a judgment of the stretch after the first `Stop` says about the rules `of` names, or every
 * rule it judged. As for a turn's own entry (`judgedTurnEntry`), a rule whose check did not finish
 * leaves the correction `unchecked` (`check_unfinished`) with the violations that were confirmed:
 * an unfinished check of a held rule never reads as the turn putting it right.
 */
function afterHoldOf(result: TurnRangeJudgment, of?: ReadonlySet<string>): TurnJudgmentAfterHold {
  const { judgment } = result;
  if (judgment.status !== "judged")
    return { status: "unchecked", reason: judgment.reason, violations: [] };
  const named = (ruleId: string) => of === undefined || of.has(ruleId);
  const violations = judgment.violations.filter((violation) => named(violation.ruleId));
  return judgment.rules.some((rule) => rule.result === "unchecked" && named(rule.ruleId))
    ? { status: "unchecked", reason: "check_unfinished", violations }
    : { status: "judged", violations };
}

async function judgeAfterHold(
  input: TurnJudgmentStopInput,
  ports: TurnJudgmentStopPorts,
): Promise<void> {
  const now = ports.now();
  const turn = await identify(input, ports, now);
  const found = await firstStopEntry(input, ports, turn, now);
  // ADR-0757: nothing can be recorded over a record that cannot be read, so no call is made.
  if (found === "unreadable") return noteUnrecorded(input, ports, turn, now);
  if (found === null) {
    // With the marker, the turn is known and was never recorded: judge it whole. Without it, the
    // first `Stop` judged the turn and something else held it, or it recorded nothing; judging the
    // turn again would count it twice. Its prompt does not tell these apart: the first `Stop` of a
    // marked turn closed the marker and recorded under the marker's key.
    if (turn.namedBy === "marker" && turn.transcript !== null)
      await judgeWholeTurn(input, ports, false);
    return;
  }
  const { first, named, heldRules } = found;
  const deadline = input.startedAt + TURN_JUDGMENT_HANDLER_LIMIT_MS - TURN_JUDGMENT_MARGIN_MS;
  // A first judgment that did not finish is the turn's own, done again over what the first read.
  const whole = first.status !== "judged";
  // The held turn and every entry the hold named record what the turn wrote after it (ADR-0744).
  // Only `afterHold` is written, onto each entry as the record holds it then: the resident may
  // have judged one of them while this `Stop` ran its calls.
  const after = (
    own: TurnJudgmentAfterHold,
    each: (item: TurnJudgmentEntry) => TurnJudgmentAfterHold,
  ) => {
    const updatedAt = ports.now().toISOString();
    return record(
      input,
      ports,
      [
        { ...first, updatedAt, afterHold: own },
        ...named.map((item) => ({ ...item, updatedAt, afterHold: each(item) })),
      ],
      { only: "afterHold" },
    );
  };
  const unchecked = (reason: NonNullable<TurnJudgmentAfterHold["reason"]>) => {
    const afterHold = { status: "unchecked" as const, reason, violations: [] };
    return after(afterHold, () => afterHold);
  };
  // A first `Stop` that read no transcript, such as one that found neither an open-turn marker nor
  // the turn's prompt, left no point to judge the turn's later words from, so the correction is
  // recorded unchecked.
  const transcript = first.transcript;
  if (transcript === null) {
    await unchecked("transcript_unreadable");
    return;
  }
  const end = await ports.transcriptEnd(transcript.path).catch(() => null);
  if (deadline - ports.clock() < TURN_JUDGMENT_MINIMUM_MS || end === null) {
    await unchecked(end === null ? "transcript_unreadable" : "budget");
    return;
  }
  const namedRules = [...new Set(heldRules)];
  const [rules, work] = await Promise.all([
    ports.rules({
      evidenceRoot: input.evidenceRoot,
      executionRoot: input.executionRoot,
      provider: input.provider,
      providerSessionId: input.providerSessionId,
      now,
      include: [...first.rules.map((rule) => rule.ruleId), ...namedRules],
    }),
    turnPromiseWork(ports, input.evidenceRoot, turn.agent),
  ]);
  if (rules === null) {
    await unchecked("rules_unreadable");
    return;
  }
  // The requirement of ADR-0747 is no owner rule, so the store never holds it: the first judgment
  // recorded it, a hold named an earlier turn's promise, or a turn judged whole for the first time
  // is given it.
  const promised = [...first.rules.map((rule) => rule.ruleId), ...namedRules].includes(
    TURN_PROMISE_REQUIREMENT_ID,
  );
  const { rules: own, openWork } = promiseJudged(
    first.rules.length === 0
      ? rules.selected
      : first.rules.flatMap(({ ruleId }) => rules.byId.get(ruleId) ?? []),
    work,
    first.rules.length === 0 || promised,
  );
  // What the turn wrote about the named rules is counted on its own entry, once.
  const judged = [
    ...own,
    ...namedRules.flatMap((ruleId) =>
      own.some((rule) => rule.ruleId === ruleId) ? [] : (rules.byId.get(ruleId) ?? []),
    ),
  ];
  const bound = await ports.openAsk(input.provider, deadline);
  // The stretch after the hold ends with the message the provider just reported; the stretch the
  // first `Stop` read ended before it.
  const judge = (start: number, until: number, lastMessage: string | null) =>
    judgeTurnRange(
      {
        entry: first,
        range: { path: transcript.path, start, end: until },
        lastMessage,
        openWork,
        rules: judged,
      },
      input.provider,
      input.executionRoot,
      ports,
      bound.ask,
    );
  const since = judge(transcript.end, end, input.lastAssistantMessage);
  const correction = (result: TurnRangeJudgment) =>
    after(afterHoldOf(result), (item) => afterHoldOf(result, violatedRules(item)));
  if (!whole) {
    await correction(await since);
    return;
  }
  // The turn's own judgment is done again over the stretch the first `Stop` read, as the resident
  // judges it, and what the turn wrote after the hold is its correction as when the first judged
  // it. So the resident judging the entry meanwhile leaves the stretch after the hold recorded.
  const [result, later] = await Promise.all([judge(transcript.start, transcript.end, null), since]);
  // Written only onto the entry as this `Stop` read it: the resident judges an unchecked entry,
  // held or not, while turns run, and a judgment it recorded meanwhile stays. The correction is
  // written after it, as `afterHold` alone, so no race drops it.
  await record(input, ports, [judgedTurnEntry(first, judged, result, bound.judge, ports.now())], {
    readAs: [first],
  });
  await correction(later);
}

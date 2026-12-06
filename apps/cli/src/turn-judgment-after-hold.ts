// ADR-0738, "The second `Stop`": a turn its first `Stop` held ends at its second, which judges
// what the turn wrote after the first and records it beside the first judgment, never holding the
// turn again.
import type { TurnJudgmentAfterHold, TurnJudgmentEntry } from "@lervo/repository-knowledge-runtime";
import { judgedTurnEntry } from "@lervo/repository-knowledge-runtime";

import type { TurnJudgmentStopPorts } from "./turn-judgment-ports.js";
import { judgeTurnRange } from "./turn-judgment-run.js";
import {
  identify,
  judgeWholeTurn,
  record,
  TURN_JUDGMENT_HANDLER_LIMIT_MS,
  TURN_JUDGMENT_MARGIN_MS,
  TURN_JUDGMENT_MINIMUM_MS,
  type TurnIdentity,
  type TurnJudgmentStopInput,
} from "./turn-judgment-stop.js";

/**
 * The second `Stop` of a turn its first held: it judges what the turn wrote after the first, when
 * the first judged the turn, and the whole turn otherwise. It records what it finds and never
 * holds the turn again. It never throws.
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
 * The entry the turn's first `Stop` wrote. That `Stop` closed the turn's open-turn marker when it
 * recorded the turn, so a second `Stop` finds no marker. It takes the session's newest entry
 * instead, only when the judgment held that turn, its second `Stop` has not recorded yet, it reads
 * the same transcript, and no note says a later first `Stop` of the session could not record its
 * judgment. Any other entry may be an earlier turn's, so it is never taken.
 */
async function firstStopEntry(
  input: TurnJudgmentStopInput,
  ports: TurnJudgmentStopPorts,
  turn: TurnIdentity,
  now: Date,
): Promise<TurnJudgmentEntry | null> {
  const entries = await ports.readRecord(input.evidenceRoot, now).catch(() => []);
  const marked = entries.find((item) => item.turnKey === turn.turnKey);
  if (marked !== undefined) return marked;
  const newest = entries.filter((item) => item.sessionDigest === turn.sessionDigest).at(-1);
  if (
    newest === undefined ||
    newest.held !== true ||
    newest.afterHold !== undefined ||
    newest.transcript === null
  )
    return null;
  if (input.transcriptPath !== undefined && newest.transcript.path !== input.transcriptPath)
    return null;
  const notes = await ports
    .readUnrecorded(input.evidenceRoot, now, TURN_JUDGMENT_HANDLER_LIMIT_MS * 60)
    .catch(() => null);
  if (
    notes === null ||
    notes.some((note) => note.sessionDigest === turn.sessionDigest && note.at > newest.at)
  )
    return null;
  return newest;
}

async function judgeAfterHold(
  input: TurnJudgmentStopInput,
  ports: TurnJudgmentStopPorts,
): Promise<void> {
  const now = ports.now();
  const turn = await identify(input, ports, now);
  const first = await firstStopEntry(input, ports, turn, now);
  if (first === null || first.transcript === null) {
    // With the marker, the turn is known and was never recorded: judge it whole. Without it, the
    // first `Stop` judged the turn and something else held it, or it recorded nothing; judging the
    // last message again would count the turn twice.
    if (turn.transcript !== null) await judgeWholeTurn(input, ports, false);
    return;
  }
  const end = await ports.transcriptEnd(first.transcript.path).catch(() => null);
  const deadline = input.startedAt + TURN_JUDGMENT_HANDLER_LIMIT_MS - TURN_JUDGMENT_MARGIN_MS;
  // A first judgment that did not finish is the turn's own, done again over the whole turn.
  const whole = first.status !== "judged";
  const after = (afterHold: TurnJudgmentAfterHold) =>
    record(input, ports, [{ ...first, updatedAt: ports.now().toISOString(), afterHold }]);
  if (deadline - ports.clock() < TURN_JUDGMENT_MINIMUM_MS || end === null) {
    if (!whole)
      await after({
        status: "unchecked",
        reason: end === null ? "transcript_unreadable" : "budget",
        violations: [],
      });
    return;
  }
  const rules = await ports.rules({
    evidenceRoot: input.evidenceRoot,
    executionRoot: input.executionRoot,
    provider: input.provider,
    providerSessionId: input.providerSessionId,
    now,
    include: first.rules.map((rule) => rule.ruleId),
  });
  if (rules === null) {
    if (!whole) await after({ status: "unchecked", reason: "rules_unreadable", violations: [] });
    return;
  }
  const judged =
    first.rules.length === 0
      ? rules.selected
      : first.rules.flatMap(({ ruleId }) => rules.byId.get(ruleId) ?? []);
  const bound = await ports.openAsk(input.provider, deadline);
  const result = await judgeTurnRange(
    {
      entry: first,
      range: {
        path: first.transcript.path,
        start: whole ? first.transcript.start : first.transcript.end,
        end,
      },
      lastMessage: input.lastAssistantMessage,
      openWork: [],
      rules: judged,
    },
    input.provider,
    input.executionRoot,
    ports,
    bound.ask,
  );
  if (whole) {
    await record(input, ports, [judgedTurnEntry(first, judged, result, bound.judge, ports.now())]);
    return;
  }
  await after(
    result.judgment.status === "judged"
      ? { status: "judged", violations: result.judgment.violations }
      : { status: "unchecked", reason: result.judgment.reason, violations: [] },
  );
}

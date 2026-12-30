// ADR-0738, "The second `Stop`": a turn held at its first `Stop` ends at its second, which judges
// what the turn wrote after the first and records it beside the first judgment, never holding the
// turn again.
import { TURN_PROMISE_REQUIREMENT_ID } from "@lervo/repository-knowledge";
import type { TurnJudgmentAfterHold, TurnJudgmentEntry } from "@lervo/repository-knowledge-runtime";
import {
  afterHoldOf,
  judgedTurnEntry,
  recordedJudgmentAsk,
  violatedRuleIds,
} from "@lervo/repository-knowledge-runtime";

import type { SessionAgent } from "./session-agent.js";
import { firstStopEntry } from "./turn-judgment-first-entry.js";
import { withAgentInstructions } from "./turn-judgment-instructions.js";
import type { TurnJudgmentStopPorts } from "./turn-judgment-ports.js";
import { judgedPromiseWork, promiseJudged, turnPromiseWork } from "./turn-judgment-promise.js";
import { noteUnrecorded, record } from "./turn-judgment-record.js";
import { judgeTurnRange, type TurnRangeJudgment } from "./turn-judgment-run.js";
import { sendBackRecorded } from "./turn-judgment-send-back.js";
import { identify, judgeWholeTurn, type TurnJudgmentStopInput } from "./turn-judgment-stop.js";
import { judgmentDeadline, TURN_JUDGMENT_MINIMUM_MS } from "./turn-judgment-time.js";

/**
 * The second `Stop` of a turn its first held, for the judgment or any other check: it judges what
 * the turn wrote after the first, and judges again what the first read when the first did not
 * finish. It records what it finds and never holds the turn again. It never throws.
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

type TranscriptStretch = { path: string; start: number; end: number };

/**
 * Writes what the turn wrote after its hold onto the held turn and every entry the hold named
 * (ADR-0744). Only `afterHold` is written, onto each entry as the record holds it then: the
 * resident may have judged one of them while this `Stop` ran its calls. The held turn's names the
 * stretch it judged, when known, and each named entry's names the held turn, so the resident
 * judges an unchecked correction again for all of them (ADR-0764). `open` writes them `pending`
 * before the calls: a `Stop` ended during them leaves the stretch for the resident, and another
 * `Stop` of the turn finds it taken (ADR-1016).
 */
function afterHoldWriter(
  input: TurnJudgmentStopInput,
  ports: TurnJudgmentStopPorts,
  first: TurnJudgmentEntry,
  named: TurnJudgmentEntry[],
  now: Date,
) {
  const after = async (
    own: TurnJudgmentAfterHold,
    each: (item: TurnJudgmentEntry) => TurnJudgmentAfterHold,
    stretch?: TranscriptStretch,
    waitMs?: number,
  ) => {
    const updatedAt = ports.now().toISOString();
    const at = now.toISOString();
    const entry: TurnJudgmentEntry = {
      ...first,
      updatedAt,
      afterHold: stretch === undefined ? own : { ...own, transcript: stretch, at },
    };
    const written = await record(
      input,
      ports,
      [
        entry,
        ...named.map((item) => ({
          ...item,
          updatedAt,
          afterHold: {
            ...each(item),
            by: first.turnKey,
            ...(stretch === undefined ? {} : { at }),
          },
        })),
      ],
      { only: "afterHold", ...(waitMs === undefined ? {} : { waitMs }) },
    );
    // `first` as the record holds it once this is written; a failed write leaves it as it was.
    return { written, entry: written === null ? first : entry };
  };
  const open = (stretch: TranscriptStretch, waitMs: number) => {
    const afterHold = { status: "pending" as const, violations: [] };
    return after(afterHold, () => afterHold, stretch, waitMs);
  };
  const unchecked = (
    reason: NonNullable<TurnJudgmentAfterHold["reason"]>,
    stretch?: TranscriptStretch,
  ) => {
    const afterHold = { status: "unchecked" as const, reason, violations: [] };
    return after(afterHold, () => afterHold, stretch);
  };
  return { after, open, unchecked };
}

/**
 * The rules a second `Stop` judges with: the first judgment's, and each rule a hold named, with
 * the open records the promise requirement reads, now and when the turn ended.
 */
function afterHoldRules(
  first: TurnJudgmentEntry,
  namedRules: readonly string[],
  rules: NonNullable<Awaited<ReturnType<TurnJudgmentStopPorts["rules"]>>>,
  work: Awaited<ReturnType<typeof turnPromiseWork>>,
) {
  // The requirement of ADR-0747 is no owner rule, so the store never holds it: the first judgment
  // recorded it, a hold named an earlier turn's promise, or a turn judged whole for the first time
  // is given it.
  const promised = [...first.rules.map((rule) => rule.ruleId), ...namedRules].includes(
    TURN_PROMISE_REQUIREMENT_ID,
  );
  const firstRules =
    first.rules.length === 0
      ? rules.selected
      : first.rules.flatMap(({ ruleId }) => rules.byId.get(ruleId) ?? []);
  const add = first.rules.length === 0 || promised;
  const { rules: own, openWork } = promiseJudged(firstRules, work, add);
  const openWhenEnded = promiseJudged(firstRules, work, add, first.at).openWork;
  // What the turn wrote about the named rules is counted on its own entry, once.
  const judged = [
    ...own,
    ...namedRules.flatMap((ruleId) =>
      own.some((rule) => rule.ruleId === ruleId) ? [] : (rules.byId.get(ruleId) ?? []),
    ),
  ];
  return { judged, openWork, openWhenEnded };
}

/** The agent `entry` names, as its first `Stop` read it; null when it names none. */
const recordedAgent = (entry: TurnJudgmentEntry): SessionAgent | null =>
  entry.agentId === null
    ? null
    : { agentId: entry.agentId, conversationId: entry.session?.conversationId ?? null };

/** `entry`, naming the agent a later `Stop` read when its first could not. */
const ofAgent = (entry: TurnJudgmentEntry, agent: SessionAgent | null): TurnJudgmentEntry =>
  entry.agentId !== null || agent === null
    ? entry
    : {
        ...entry,
        agentId: agent.agentId,
        ...(entry.session === undefined
          ? {}
          : { session: { ...entry.session, conversationId: agent.conversationId } }),
      };

/**
 * The stretch a turn wrote after its hold: its words from where the first `Stop` read to now. With
 * a reason when this `Stop` cannot judge it, and then the stretch too when it is known, so the
 * resident can.
 */
async function afterHoldStretch(
  ports: TurnJudgmentStopPorts,
  first: TurnJudgmentEntry,
  agentUnread: boolean,
  deadline: number,
): Promise<
  | { reason: null; transcript: TranscriptStretch; stretch: TranscriptStretch }
  | { reason: NonNullable<TurnJudgmentAfterHold["reason"]>; stretch?: TranscriptStretch }
> {
  // A first `Stop` that read no transcript, such as one that found neither an open-turn marker nor
  // the turn's prompt, left no point to judge the turn's later words from, so the correction is
  // recorded unchecked.
  const transcript = first.transcript;
  if (transcript === null) return { reason: "transcript_unreadable" };
  const end = await ports.transcriptEnd(transcript.path).catch(() => null);
  if (end === null) return { reason: "transcript_unreadable" };
  const stretch = { path: transcript.path, start: transcript.end, end };
  if (agentUnread) return { reason: "agent_unreadable", stretch };
  if (deadline - ports.clock() < TURN_JUDGMENT_MINIMUM_MS) return { reason: "budget", stretch };
  return { reason: null, transcript, stretch };
}

/** What judging a turn whole again confirmed for a rule its first judgment confirmed nothing of. */
const heldByNothing = (rejudged: TurnJudgmentEntry, first: TurnJudgmentEntry) =>
  rejudged.violations.filter(
    (violation) => !first.violations.some((held) => held.ruleId === violation.ruleId),
  );

async function judgeAfterHold(
  input: TurnJudgmentStopInput,
  ports: TurnJudgmentStopPorts,
): Promise<void> {
  const now = ports.now();
  const turn = await identify(input, ports, now);
  const found = await firstStopEntry(input, ports, turn, now);
  if (found === "ended") return;
  // ADR-0757: nothing can be recorded over a record that cannot be read, so no call is made. Words
  // the record cannot place in a turn are not judged as another turn's; the note says they were not.
  if (found === "unreadable" || found === "unattributed")
    return noteUnrecorded(input, ports, turn, now);
  if (found === "never_recorded") {
    if (turn.transcript === null) return noteUnrecorded(input, ports, turn, now);
    await judgeWholeTurn(input, ports, false);
    return;
  }
  const { first, named, heldRules: namedRules } = found;
  // A session's agent does not change, so what the first `Stop` read of it answers for a second one
  // that cannot read it, as it answers for the resident.
  const agent = turn.agent ?? recordedAgent(first);
  const deadline = judgmentDeadline(input);
  // A first judgment that did not finish is the turn's own, done again over what the first read.
  // One still `pending` runs on parked and records itself (ADR-0907), so it is not made twice.
  const whole = first.status !== "judged" && first.status !== "pending";
  const { after, open, unchecked } = afterHoldWriter(input, ports, first, named, now);
  const readable = await afterHoldStretch(
    ports,
    first,
    agent === null && turn.agentUnreadable,
    deadline,
  );
  if (readable.reason !== null) {
    await unchecked(readable.reason, readable.stretch);
    return;
  }
  const { transcript, stretch } = readable;
  // The lock wait comes out of the time left and never leaves less than the minimum.
  const opened = await open(stretch, deadline - ports.clock() - TURN_JUDGMENT_MINIMUM_MS);
  // Another `Stop` of the turn has these words. A record that could not be written may be by the
  // time the calls end, so they are still made.
  if (opened.written !== null && !opened.written.includes(first.turnKey)) return;
  const [rules, work] = await Promise.all([
    withAgentInstructions(
      ports.instructions,
      { root: input.executionRoot, agentId: agent?.agentId ?? null },
      ports.rules({
        evidenceRoot: input.evidenceRoot,
        executionRoot: input.executionRoot,
        provider: input.provider,
        providerSessionId: input.providerSessionId,
        now,
        include: [...first.rules.map((rule) => rule.ruleId), ...namedRules],
      }),
    ),
    // A turn judged whole again is judged against the records open when it ended, so a record
    // closed since then is read too; the stretch after the hold reads the records as they are.
    turnPromiseWork(ports, input.evidenceRoot, agent, whole ? first.at : null),
  ]);
  if (rules === null) {
    await unchecked("rules_unreadable", stretch);
    return;
  }
  const { judged, openWork, openWhenEnded } = afterHoldRules(first, namedRules, rules, work);
  const bound = await ports.openAsk(input.provider, deadline);
  const ask = recordedJudgmentAsk({
    root: input.evidenceRoot,
    ask: bound.ask,
    strongModel: bound.strongModel,
    call: {
      source: "turn_after_hold",
      ...bound.judge,
      sessionDigest: first.sessionDigest,
      turnKey: first.turnKey,
      wordsEnd: null,
    },
    now: ports.now,
  });
  // The stretch after the hold ends with the message the provider just reported; the stretch the
  // first `Stop` read ended before it.
  const judge = (
    start: number,
    until: number,
    lastMessage: string | null,
    records: typeof openWork = openWork,
  ) =>
    judgeTurnRange(
      {
        entry: first,
        range: { path: transcript.path, start, end: until },
        lastMessage,
        openWork: records,
        rules: judged,
      },
      input.provider,
      input.executionRoot,
      ports,
      ask,
    );
  const since = judge(stretch.start, stretch.end, input.lastAssistantMessage);
  // A later judgment reads the same stretch, so a position names the same message in each. What
  // the turn wrote after its hold is never held again, so all it broke goes back at the session's
  // next tool call (ADR-0854).
  const correction = async (result: TurnRangeJudgment) => {
    const { written } = await after(
      afterHoldOf(result),
      (item) => afterHoldOf(result, violatedRuleIds(item)),
      stretch,
    );
    if (written?.includes(first.turnKey) === true)
      await sendBackRecorded(input, ports, {
        entry: first,
        part: "after_hold",
        stretch,
        rules: judged,
        judgment: result.judgment,
        work: judgedPromiseWork(work, agent, now.toISOString()),
        send: result.judgment.status === "judged" ? result.judgment.violations : [],
      });
  };
  if (!whole) {
    await correction(await since);
    return;
  }
  // The turn's own judgment is done again over the stretch the first `Stop` read, as the resident
  // judges it, and what the turn wrote after the hold is its correction as when the first judged
  // it. So the resident judging the entry meanwhile leaves the stretch after the hold recorded.
  const [result, later] = await Promise.all([
    judge(transcript.start, transcript.end, null, openWhenEnded),
    since,
  ]);
  // Written only onto the entry as this `Stop` read it: the resident judges an unchecked entry,
  // held or not, while turns run, and a judgment it recorded meanwhile stays. The correction is
  // written after it, as `afterHold` alone, so no race drops it.
  const rejudged = judgedTurnEntry(ofAgent(first, agent), judged, result, bound.judge, ports.now());
  const written = await record(input, ports, [rejudged], { readAs: [opened.entry] });
  // The first `Stop` held what it confirmed before it stopped; what this judgment adds was held by
  // nothing, so it goes back (ADR-0854).
  if (written?.includes(first.turnKey) === true)
    await sendBackRecorded(input, ports, {
      entry: rejudged,
      part: "turn",
      stretch: rejudged.transcript,
      rules: judged,
      judgment: result.judgment,
      work: judgedPromiseWork(work, agent, first.at),
      send: heldByNothing(rejudged, first),
    });
  await correction(later);
}

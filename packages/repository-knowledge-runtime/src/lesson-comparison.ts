// ADR-0928: the comparison of an agent's next step with the lessons it holds. An agent recognises
// its lessons and breaks them all the same, because nothing makes it read the step it drafted
// against them. A pre-tool hook that refuses a consequential call once is that reading: the
// drafted call is in the conversation, it has not run, and the agent's own next request compares
// it. Whether this lowers broken lessons in real work is unknown, so it runs only in a trial, and
// a trial leaves half of its turns alone. This module is the record's shape and the pure
// decisions on it; `lesson-comparison-store.ts` keeps it.
import { createHash } from "node:crypto";

/** A trial's turns are either held for the comparison or only counted. */
export const LESSON_COMPARISON_ARMS = ["compare", "control"] as const;
export type LessonComparisonArm = (typeof LESSON_COMPARISON_ARMS)[number];

/** Holds one turn can get; a backstop against a turn that never sends the held step. */
export const MAXIMUM_LESSON_HOLDS = 12;
/** The calls and turns one session's record keeps; the oldest go first, and the record says so. */
const MAXIMUM_CALLS = 32;
const MAXIMUM_TURNS = 128;
/** A trial ends by itself after at most this many days. */
export const MAXIMUM_LESSON_TRIAL_DAYS = 14;

export interface LessonComparisonTrial {
  id: string;
  startedAt: string;
  endsAt: string;
}

/**
 * What became of one call the trial covers:
 * - `counted`: the control arm let it run.
 * - `held`: refused once, and no later call has answered it yet.
 * - `sent_same`: held, then sent again unchanged.
 * - `sent_changed`: held, then a call of the same kinds came with another input.
 * - `answers_hold`: the call that answered a hold; it runs.
 * - `past_limit`: the turn had its {@link MAXIMUM_LESSON_HOLDS} holds, so it runs uncompared.
 */
export type LessonComparisonOutcome =
  "counted" | "held" | "sent_same" | "sent_changed" | "answers_hold" | "past_limit";

export interface LessonComparisonCall {
  /** The provider's ID of the call, which finds its text in the transcript; null when not given. */
  toolUseId: string | null;
  at: string;
  /** The actions it runs, such as `commit`, or `work` for a change of a work record. */
  kinds: string[];
  /** The digest of the tool's name and input. The input itself is never kept. */
  digest: string;
  outcome: LessonComparisonOutcome;
}

export interface LessonComparisonTurn {
  /** The turn's context event, which names it in Lervo's other records. */
  key: string;
  trialId: string;
  arm: LessonComparisonArm;
  openedAt: string;
  /** The lessons the session held in full at the turn's first covered call. */
  lessons: number;
  /** Holds the turn got, kept apart from `calls` so that dropping one frees no hold. */
  holds: number;
  calls: LessonComparisonCall[];
  /** Covered calls left out of `calls` for space. */
  callsDropped: number;
}

/** One provider session's part in the trial, oldest turn first. */
export interface LessonComparisonRecord {
  provider: "claude" | "codex";
  agentId: string;
  transcriptPath: string;
  updatedAt: string;
  turns: LessonComparisonTurn[];
  /** Turns left out of `turns` for space. */
  turnsDropped: number;
  /** Covered calls no open turn could be named for; they ran uncompared and are in no arm. */
  unplacedCalls: number;
}

/** Whether `trial` covers `now`. */
export function lessonTrialRuns(trial: LessonComparisonTrial, now: Date): boolean {
  return Date.parse(trial.startedAt) <= now.getTime() && now.getTime() < Date.parse(trial.endsAt);
}

/** The arm of a turn: half of a trial's turns each, told by the turn's name alone. */
export function lessonComparisonArm(trialId: string, turnKey: string): LessonComparisonArm {
  const first = createHash("sha256").update(`${trialId}\0${turnKey}`).digest()[0]!;
  return first % 2 === 0 ? "compare" : "control";
}

export interface CoveredCall {
  trialId: string;
  agentId: string;
  provider: "claude" | "codex";
  transcriptPath: string;
  /** The session's open turn; null when Lervo cannot name it. */
  turn: { key: string; openedAt: string } | null;
  lessons: number;
  toolUseId: string | null;
  kinds: readonly string[];
  digest: string;
  now: Date;
}

const sameKinds = (left: readonly string[], right: readonly string[]) =>
  left.length === right.length && left.every((kind) => right.includes(kind));

/** What the compare arm does with one call, and the turn's earlier calls after it. */
function compared(
  { calls, holds }: LessonComparisonTurn,
  call: CoveredCall,
): { outcome: LessonComparisonOutcome; calls: LessonComparisonCall[] } {
  const settled = (at: number, outcome: LessonComparisonOutcome) =>
    calls.map((item, index) => (index === at ? { ...item, outcome } : item));
  const wasHeld = (item: LessonComparisonCall) =>
    item.outcome === "held" || item.outcome === "sent_same" || item.outcome === "sent_changed";
  // The same call first: two calls held together are each answered by their own.
  const same = calls.findLastIndex((item) => item.digest === call.digest && wasHeld(item));
  if (same !== -1)
    return {
      outcome: "answers_hold",
      calls: calls[same]!.outcome === "held" ? settled(same, "sent_same") : [...calls],
    };
  const waiting = calls.findIndex(
    (item) => item.outcome === "held" && sameKinds(item.kinds, call.kinds),
  );
  if (waiting !== -1) return { outcome: "answers_hold", calls: settled(waiting, "sent_changed") };
  return {
    outcome: holds >= MAXIMUM_LESSON_HOLDS ? "past_limit" : "held",
    calls: [...calls],
  };
}

/** Records one covered call, and says whether the hook refuses it this once. */
export function coverCall(
  current: LessonComparisonRecord | null,
  call: CoveredCall,
): { record: LessonComparisonRecord; held: boolean } {
  const base: LessonComparisonRecord = {
    turns: [],
    turnsDropped: 0,
    unplacedCalls: 0,
    ...current,
    provider: call.provider,
    agentId: call.agentId,
    transcriptPath: call.transcriptPath,
    updatedAt: call.now.toISOString(),
  };
  if (call.turn === null)
    return { record: { ...base, unplacedCalls: base.unplacedCalls + 1 }, held: false };
  const { key, openedAt } = call.turn;
  const found = base.turns.findIndex((turn) => turn.key === key && turn.trialId === call.trialId);
  const turn: LessonComparisonTurn = base.turns[found] ?? {
    key,
    trialId: call.trialId,
    arm: lessonComparisonArm(call.trialId, key),
    openedAt,
    lessons: call.lessons,
    holds: 0,
    calls: [],
    callsDropped: 0,
  };
  const { outcome, calls } =
    turn.arm === "control"
      ? { outcome: "counted" as const, calls: turn.calls }
      : compared(turn, call);
  const all = [
    ...calls,
    {
      toolUseId: call.toolUseId,
      at: call.now.toISOString(),
      kinds: [...call.kinds],
      digest: call.digest,
      outcome,
    },
  ];
  const kept = all.slice(-MAXIMUM_CALLS);
  const next = {
    ...turn,
    holds: turn.holds + (outcome === "held" ? 1 : 0),
    calls: kept,
    callsDropped: turn.callsDropped + all.length - kept.length,
  };
  const turns = found === -1 ? [...base.turns, next] : base.turns.with(found, next);
  const keptTurns = turns.slice(-MAXIMUM_TURNS);
  return {
    record: {
      ...base,
      turns: keptTurns,
      turnsDropped: base.turnsDropped + turns.length - keptTurns.length,
    },
    held: outcome === "held",
  };
}

/** The record without a hold whose answer never went out, so the next call is compared instead. */
export function withoutUnansweredHold(
  record: LessonComparisonRecord,
  hold: { turnKey: string; digest: string; at: string },
): LessonComparisonRecord {
  const unanswered = (call: LessonComparisonCall) =>
    call.outcome === "held" && call.digest === hold.digest && call.at === hold.at;
  return {
    ...record,
    turns: record.turns.map((turn) => {
      if (turn.key !== hold.turnKey) return turn;
      const calls = turn.calls.filter((call) => !unanswered(call));
      return { ...turn, calls, holds: turn.holds - (turn.calls.length - calls.length) };
    }),
  };
}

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
/** The drafts of one hold that another check refused, by digest; the oldest go first. */
const MAXIMUM_REFUSED_DRAFTS = 8;
/** A trial ends by itself after at most this many days. */
export const MAXIMUM_LESSON_TRIAL_DAYS = 14;

export interface LessonComparisonTrial {
  id: string;
  startedAt: string;
  endsAt: string;
}

/**
 * What became of one hold:
 * - `waiting`: refused once, and no call has answered it yet.
 * - `sent_same`: the held call came again unchanged and ran.
 * - `sent_changed`: a call of the same kinds, drafted after the refusal, ran in its place.
 * - `unclear`: such a call ran, but whether it was drafted after the refusal is unknown.
 */
export const LESSON_HOLD_STATES = ["waiting", "sent_same", "sent_changed", "unclear"] as const;
export type LessonHoldState = (typeof LESSON_HOLD_STATES)[number];

/** One call as it was sent. Its input is never kept. */
export interface LessonComparisonDraft {
  /** The provider's ID of the call, which finds its text in the transcript; null when not given. */
  toolUseId: string | null;
  at: string;
  /** The digest of the tool's name and input. */
  digest: string;
}

export interface LessonHold {
  /** The call that was refused; it never ran. */
  draft: LessonComparisonDraft;
  /** The actions it runs, such as `commit`, or `work` for a change of a work record. */
  kinds: string[];
  state: LessonHoldState;
  /** The call that ran in its place; null while the hold waits. */
  answer: LessonComparisonDraft | null;
  /** The digests of answers another check of Lervo refused, after which the hold waited on. */
  refused: string[];
}

/**
 * One turn of a trial. Everything the grading reads is here whatever the turn's length: its first
 * covered call and every hold. The other covered calls are only counted, in both arms alike.
 */
export interface LessonComparisonTurn {
  /** The turn's context event, which names it in Lervo's other records. */
  key: string;
  trialId: string;
  arm: LessonComparisonArm;
  openedAt: string;
  provider: "claude" | "codex";
  /** The digest that names the provider session, whose turns are resampled together. */
  session: string;
  agentId: string;
  transcriptPath: string;
  /** The lessons the session held in full at the turn's first covered call. */
  lessons: number;
  firstCall: Pick<LessonComparisonDraft, "toolUseId" | "at">;
  /** Covered calls, held ones among them. */
  calls: number;
  holds: LessonHold[];
  /** Calls that ran uncompared because the turn had its {@link MAXIMUM_LESSON_HOLDS} holds. */
  pastLimit: number;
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
  provider: "claude" | "codex";
  session: string;
  agentId: string;
  transcriptPath: string;
  turn: { key: string; openedAt: string };
  lessons: number;
  toolUseId: string | null;
  kinds: readonly string[];
  digest: string;
  now: Date;
}

/**
 * How a call stands to a held one: drafted `together` with it in one message, so before its
 * refusal was read; drafted `later`; or `unknown`.
 */
export type DraftRelation = "together" | "later" | "unknown";

export type CoveredCallResult =
  /** The call runs or, when `held`, is refused this once; `answers` when it answered a hold. */
  | { turn: LessonComparisonTurn; held: boolean; answers: boolean }
  /** Undecided until the relation of the call to the held call `ask` is given. */
  | { ask: string };

const sameKinds = (left: readonly string[], right: readonly string[]) =>
  left.length === right.length && left.every((kind) => right.includes(kind));

/** The hold `call` answers and what that makes of it, or `runs`, `held`, or a relation to ask. */
function comparedWith(
  holds: readonly LessonHold[],
  call: CoveredCall,
  relations: ReadonlyMap<string, DraftRelation>,
): { at: number; state: LessonHoldState } | { ask: string } | "runs" | "held" {
  // A call the turn already compared: held itself, or sent in a held one's place.
  const known = holds.findLastIndex(
    ({ draft, answer, refused }) =>
      draft.digest === call.digest ||
      answer?.digest === call.digest ||
      refused.includes(call.digest),
  );
  if (known !== -1) {
    const { state, draft } = holds[known]!;
    if (state !== "waiting") return "runs";
    return { at: known, state: draft.digest === call.digest ? "sent_same" : "sent_changed" };
  }
  for (const [at, { state, kinds, draft }] of holds.entries()) {
    if (state !== "waiting" || !sameKinds(kinds, call.kinds)) continue;
    const { toolUseId } = draft;
    const relation =
      toolUseId === null || call.toolUseId === null ? "unknown" : relations.get(toolUseId);
    if (relation === undefined) return { ask: toolUseId! };
    // Two steps drafted in one message: this one was not read against the lessons either.
    if (relation === "together") continue;
    return { at, state: relation === "later" ? "sent_changed" : "unclear" };
  }
  return "held";
}

/** Counts one covered call in its turn, and says whether the hook refuses it this once. */
export function coverCall(
  current: LessonComparisonTurn | null,
  call: CoveredCall,
  relations: ReadonlyMap<string, DraftRelation> = new Map(),
): CoveredCallResult {
  const draft = { toolUseId: call.toolUseId, at: call.now.toISOString(), digest: call.digest };
  const turn: LessonComparisonTurn = current ?? {
    key: call.turn.key,
    trialId: call.trialId,
    arm: lessonComparisonArm(call.trialId, call.turn.key),
    openedAt: call.turn.openedAt,
    provider: call.provider,
    session: call.session,
    agentId: call.agentId,
    transcriptPath: call.transcriptPath,
    lessons: call.lessons,
    firstCall: { toolUseId: draft.toolUseId, at: draft.at },
    calls: 0,
    holds: [],
    pastLimit: 0,
  };
  const counted = { ...turn, calls: turn.calls + 1 };
  const runs = { turn: counted, held: false, answers: false };
  if (turn.arm === "control") return runs;
  const found = comparedWith(turn.holds, call, relations);
  if (found === "runs") return runs;
  if (found !== "held") {
    if ("ask" in found) return found;
    const { at, state } = found;
    const holds = turn.holds.with(at, { ...turn.holds[at]!, state, answer: draft });
    return { turn: { ...counted, holds }, held: false, answers: true };
  }
  if (turn.holds.length >= MAXIMUM_LESSON_HOLDS)
    return { ...runs, turn: { ...counted, pastLimit: turn.pastLimit + 1 } };
  const hold: LessonHold = {
    draft,
    kinds: [...call.kinds],
    state: "waiting",
    answer: null,
    refused: [],
  };
  return { turn: { ...counted, holds: [...turn.holds, hold] }, held: true, answers: false };
}

type SentCall = Pick<LessonComparisonDraft, "at" | "digest">;
const isCall = (draft: LessonComparisonDraft | null, { at, digest }: SentCall) =>
  draft?.at === at && draft.digest === digest;

/** The turn without a hold whose refusal never went out, so the next call is compared instead. */
export function withoutUnsentHold(
  turn: LessonComparisonTurn,
  call: SentCall,
): LessonComparisonTurn {
  return {
    ...turn,
    holds: turn.holds.filter((hold) => hold.state !== "waiting" || !isCall(hold.draft, call)),
  };
}

/** The turn after another check refused the call that answered a hold: the hold waits on. */
export function withRefusedAnswer(
  turn: LessonComparisonTurn,
  call: SentCall,
): LessonComparisonTurn {
  return {
    ...turn,
    holds: turn.holds.map((hold) =>
      isCall(hold.answer, call)
        ? {
            ...hold,
            state: "waiting",
            answer: null,
            refused: [...hold.refused, call.digest].slice(-MAXIMUM_REFUSED_DRAFTS),
          }
        : hold,
    ),
  };
}

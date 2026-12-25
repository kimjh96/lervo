// Where the time of judging and saving a turn's end went (pli_8dca1c5b). Of 91 ends that passed the
// answer's bound on 12-20 and 12-21, 27 had nothing ahead of them, and 2.8 to 15.1 seconds went by
// before their look began with no line that said on what.
import { StepTimes } from "./work-step-times.js";
import type { TurnEndPart } from "./work-room-turn-end.js";

/**
 * The steps that save an end, in their order: the calls it was told, its commits, what its results
 * landed, what the default branch holds, what it pushed, the write, its next steps, and the
 * turn's words kept with the records it reached.
 */
export const TURN_END_STEPS = [
  "told",
  "commits",
  "landed",
  "on_main",
  "pushed",
  "move",
  "next",
  "words",
] as const;
export type TurnEndStep = (typeof TURN_END_STEPS)[number];

export interface WorkTurnEndCost {
  readonly part: TurnEndPart;
  /** False when the end could not be saved; the link tries it once more, which has its own line. */
  readonly saved: boolean;
  readonly tookMs: number;
  readonly steps: Readonly<Record<TurnEndStep, number>>;
  /** The rest: the records read before and after the write. */
  readonly restMs: number;
}

/** Runs what saves a part of a turn's end, and tells `timed` what it cost, a failed one too. */
export async function timeTurnEnd<T>(
  part: TurnEndPart,
  now: () => string,
  timed: ((cost: WorkTurnEndCost) => void) | undefined,
  save: (steps: StepTimes<TurnEndStep>) => Promise<T>,
): Promise<T> {
  const steps = new StepTimes(TURN_END_STEPS, now);
  const started = Date.parse(now());
  let saved = false;
  try {
    const result = await save(steps);
    saved = true;
    return result;
  } finally {
    const tookMs = Date.parse(now()) - started;
    timed?.({ part, saved, tookMs, steps: steps.read(), restMs: tookMs - steps.sum() });
  }
}

/** The resident log's line for one end: its part, counts, and times, never a path or a record. */
export function workTurnEndLine({ part, saved, tookMs, steps, restMs }: WorkTurnEndCost): string {
  return [
    `work_turn_end part=${part}`,
    `saved=${saved}`,
    `took_ms=${tookMs}`,
    ...TURN_END_STEPS.map((step) => `${step}_ms=${steps[step]}`),
    `rest_ms=${restMs}`,
  ].join(" ");
}

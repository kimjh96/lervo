import type { RepeatedMistakeVerdict } from "./repeated-mistake-contract.js";

/**
 * The repeat measure of the agent memory report (ADR-1060): of the corrections in a window, how many
 * name a mistake the same agent was already corrected for on other work. Pure.
 */

/** One time a work, not a review, was sent back by someone other than its worker. */
export interface WorkCorrection {
  readonly itemId: string;
  /** The record's revision that sent it back; with `itemId` it names this correction. */
  readonly revision: number;
  readonly title: string;
  readonly agentId: string;
  /** The agent that sent it back; null when the owner or Lervo did. */
  readonly byAgentId: string | null;
  readonly at: string;
  /** The reviews of this work, whose records may hold the words it was sent back with. */
  readonly reviewIds: readonly string[];
}

export const workCorrectionId = ({ itemId, revision }: WorkCorrection): string =>
  `${itemId}@${revision}`;

/**
 * What is known of one correction: a judge's verdict; `first`, when its agent was not corrected
 * on other work in the look-back before it; `no_reason`, when no words of it, or of any earlier one, are kept; or
 * `unjudged`, when no judge was asked or none answered.
 */
export type RepeatOutcome = RepeatedMistakeVerdict["verdict"] | "first" | "no_reason" | "unjudged";

export type RepeatOutcomes = Readonly<Record<RepeatOutcome, number>>;

export interface RepeatedMistakes {
  /** Every correction in the window. */
  readonly corrections: number;
  /** Those a judge gave an answer to: `repeats`, `same_change`, and `different`. */
  readonly judged: number;
  readonly repeated: number;
  /** `repeated` over `judged`, or null for none. */
  readonly share: number | null;
  /** The corrections that could have repeated and whose answer is not known. */
  readonly undecided: number;
  /** The share if none of the undecided ones repeats, and if every one does; null for none. */
  readonly least: number | null;
  readonly most: number | null;
  readonly outcomes: RepeatOutcomes;
}

export function countRepeatOutcomes(outcomes: Iterable<RepeatOutcome>): RepeatOutcomes {
  const counted: Record<RepeatOutcome, number> = {
    repeats: 0,
    same_change: 0,
    different: 0,
    unknown: 0,
    unquoted: 0,
    first: 0,
    no_reason: 0,
    unjudged: 0,
  };
  for (const outcome of outcomes) counted[outcome] += 1;
  return counted;
}

const share = (part: number, whole: number) => (whole === 0 ? null : part / whole);

export function measureRepeatedMistakes(outcomes: RepeatOutcomes): RepeatedMistakes {
  const repeated = outcomes.repeats;
  const judged = repeated + outcomes.same_change + outcomes.different;
  const undecided = outcomes.unknown + outcomes.unquoted + outcomes.no_reason + outcomes.unjudged;
  return {
    corrections: judged + undecided + outcomes.first,
    judged,
    repeated,
    share: share(repeated, judged),
    undecided,
    least: share(repeated, judged + undecided),
    most: share(repeated + undecided, judged + undecided),
    outcomes,
  };
}

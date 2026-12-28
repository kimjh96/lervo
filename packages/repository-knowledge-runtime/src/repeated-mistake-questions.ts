import type { ProjectStorage } from "@lervo/project-storage";
import {
  REPEATED_MISTAKE_EARLIER_REASONS,
  REPEATED_MISTAKE_LOOK_BACK_MS,
  workCorrectionId,
  type RepeatedMistakeQuestion,
  type RepeatedMistakeVerdict,
  type RepeatOutcome,
  type SentBackReason,
  type WorkCorrection,
} from "@lervo/repository-knowledge";

import { readWorkCorrections } from "./corrected-works.js";

/** The words one correction was sent back with, or null when none are kept. */
export type SentBackReasonOf = (correction: WorkCorrection) => Promise<string | null>;

/** One correction no kept verdict answers, and what its judge is asked. */
export interface RepeatQuestion {
  readonly correctionId: string;
  readonly at: string;
  readonly question: RepeatedMistakeQuestion;
  /** The correction each earlier reason of the question is from, in the question's order. */
  readonly earlierIds: readonly string[];
}

export interface RepeatOutcomeRead {
  /** The outcome of every correction in the window; an open question's is `unjudged`. */
  readonly outcomes: readonly RepeatOutcome[];
  /** The questions still to judge, oldest correction first. */
  readonly open: readonly RepeatQuestion[];
}

/**
 * What is known of every correction made in `[since, until)`, and what is left to judge
 * (ADR-1060). A kept verdict needs no words, so it still counts once they expired. Words are read
 * only for a correction without a verdict and for the earlier ones it is compared with.
 */
export async function readRepeatOutcomes(input: {
  readonly project: Pick<ProjectStorage, "events">;
  readonly since: string;
  readonly until: string;
  /** The verdict kept for a correction, by `workCorrectionId`. */
  readonly kept: ReadonlyMap<string, RepeatedMistakeVerdict["verdict"]>;
  readonly reasonOf: SentBackReasonOf;
}): Promise<RepeatOutcomeRead> {
  const lookBack = (at: string) =>
    new Date(Date.parse(at) - REPEATED_MISTAKE_LOOK_BACK_MS).toISOString();
  const corrections = readWorkCorrections(input.project, {
    since: lookBack(input.since),
    until: input.until,
  });
  const read = new Map<string, Promise<string | null>>();
  const reasonOf = (correction: WorkCorrection) => {
    const id = workCorrectionId(correction);
    const reading = read.get(id) ?? input.reasonOf(correction);
    read.set(id, reading);
    return reading;
  };
  const outcomes: RepeatOutcome[] = [];
  const open: RepeatQuestion[] = [];
  for (const now of corrections) {
    if (now.at < input.since) continue;
    const kept = input.kept.get(workCorrectionId(now));
    if (kept !== undefined) {
      outcomes.push(kept);
      continue;
    }
    const oldest = lookBack(now.at);
    const earlier = corrections
      .filter(
        ({ agentId, itemId, at }) =>
          agentId === now.agentId && itemId !== now.itemId && at < now.at && at >= oldest,
      )
      .reverse();
    if (earlier.length === 0) {
      outcomes.push("first");
      continue;
    }
    const asked = await questionOf(now, earlier, reasonOf);
    outcomes.push(asked === null ? "no_reason" : "unjudged");
    if (asked !== null) open.push(asked);
  }
  return { outcomes, open };
}

/** The question on `now` against the newest distinct reasons of `earlier`; null without words. */
async function questionOf(
  now: WorkCorrection,
  earlier: readonly WorkCorrection[],
  reasonOf: SentBackReasonOf,
): Promise<RepeatQuestion | null> {
  const reason = await reasonOf(now);
  if (reason === null) return null;
  const seen = new Set([reason]);
  const compared: (SentBackReason & { readonly id: string })[] = [];
  for (const correction of earlier) {
    if (compared.length === REPEATED_MISTAKE_EARLIER_REASONS) break;
    const words = await reasonOf(correction);
    // One verdict often sends several works back with the same words: they are one reason.
    if (words === null || seen.has(words)) continue;
    seen.add(words);
    compared.push({ id: workCorrectionId(correction), title: correction.title, reason: words });
  }
  if (compared.length === 0) return null;
  return {
    correctionId: workCorrectionId(now),
    at: now.at,
    question: {
      now: { title: now.title, reason },
      earlier: compared.map(({ title, reason: words }) => ({ title, reason: words })),
    },
    earlierIds: compared.map(({ id }) => id),
  };
}

// ADR-1060: `lervo agent memory report --judge` asks the provider's strong tier about each
// correction no kept verdict answers. It runs only when a person or an agent asks for it, never in
// a hook or in background maintenance.
import {
  parseRepeatedMistakeResponse,
  repeatedMistakeInstruction,
  repeatedMistakeRequest,
  REPEATED_MISTAKE_QUESTION_VERSION,
} from "@lervo/repository-knowledge";
import type { RepeatQuestion } from "@lervo/repository-knowledge-runtime";

import type { KeptRepeatedMistake } from "./repeated-mistake-verdicts.js";
import type { BoundTurnJudgmentAsk } from "./turn-judgment-ask.js";

/** Few calls at once: each is a provider process on the owner's Mac. */
const CALLS_AT_ONCE = 2;
/** After this many failures in a row, such as a reached usage limit, the rest would fail too. */
const FAILURES_THAT_STOP = 4;
/** How long one run may judge. The verdicts so far are kept, so the next run goes on from them. */
export const REPEATED_MISTAKE_JUDGING_MS = 30 * 60 * 1000;

export interface RepeatedMistakeJudging {
  /** Questions that were open when the run started. */
  readonly asked: number;
  readonly answered: number;
  /** Calls that failed or answered outside the contract; their corrections stay unjudged. */
  readonly failed: number;
}

/** Judges `questions` in order, keeping each group's verdicts before the next group is asked. */
export async function judgeRepeatedMistakes(
  questions: readonly RepeatQuestion[],
  { judge, ask }: BoundTurnJudgmentAsk,
  services: {
    readonly keep: (verdicts: readonly KeptRepeatedMistake[]) => Promise<void>;
    readonly now: () => Date;
  },
): Promise<RepeatedMistakeJudging> {
  const answerTo = async ({
    correctionId,
    at,
    question,
    earlierIds,
  }: RepeatQuestion): Promise<KeptRepeatedMistake | null> => {
    const answer = await ask({
      stage: "judge",
      systemPrompt: repeatedMistakeInstruction,
      request: repeatedMistakeRequest(question),
    });
    if (answer.status === "failed") return null;
    try {
      const verdict = parseRepeatedMistakeResponse(answer.value, question);
      const named = "earlier" in verdict ? verdict : null;
      return {
        correctionId,
        correctedAt: at,
        judgedAt: services.now().toISOString(),
        judge,
        questionVersion: REPEATED_MISTAKE_QUESTION_VERSION,
        verdict: verdict.verdict,
        earlierIds: named?.earlier.map((number) => earlierIds[number - 1]!) ?? [],
        mistake: named?.mistake ?? null,
      };
    } catch (error) {
      if (error instanceof TypeError) return null;
      throw error;
    }
  };
  let answered = 0;
  let failed = 0;
  let failedInARow = 0;
  for (let from = 0; from < questions.length; from += CALLS_AT_ONCE) {
    const answers = await Promise.all(questions.slice(from, from + CALLS_AT_ONCE).map(answerTo));
    const verdicts = answers.filter((answer) => answer !== null);
    await services.keep(verdicts);
    answered += verdicts.length;
    failed += answers.length - verdicts.length;
    failedInARow = verdicts.length > 0 ? 0 : failedInARow + answers.length;
    if (failedInARow >= FAILURES_THAT_STOP) break;
  }
  return { asked: questions.length, answered, failed };
}

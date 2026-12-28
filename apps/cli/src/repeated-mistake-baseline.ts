// ADR-1060: the share of corrections that repeated a mistake before lessons said why a review sent
// work back. It is a value, not a window the report judges again: the words it was judged on expire
// after 30 days.
import { measureRepeatedMistakes, type RepeatOutcomes } from "@lervo/repository-knowledge";
import type { RepeatedMistakesBaseline } from "@lervo/repository-knowledge-runtime";

import type { RepeatedMistakeAsking } from "./repeated-mistake-verdicts.js";

/** The judge and question that gave the baseline. Only their verdicts compare with it. */
export const REPEATED_MISTAKE_BASELINE_ASKING: RepeatedMistakeAsking = {
  judge: { provider: "claude", model: "opus" },
  questionVersion: 1,
};

/** What that judge answered over the window's corrections, on 2026-12-28. */
const OUTCOMES: RepeatOutcomes = {
  repeats: 136,
  same_change: 1,
  different: 59,
  unknown: 2,
  unquoted: 0,
  first: 2,
  no_reason: 26,
  unjudged: 0,
};

/**
 * The seven days before v0.105.3 was installed, the last release that keeps no lesson of why a
 * review sent work back (ADR-0885, ADR-0895).
 */
export const REPEATED_MISTAKE_BASELINE: RepeatedMistakesBaseline = {
  since: "2026-12-15T14:19:00.000Z",
  until: "2026-12-22T14:19:00.000Z",
  repeated: measureRepeatedMistakes(OUTCOMES),
};

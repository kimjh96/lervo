// When the rule review (rule lifecycle, "The rule review") asks again: pure decisions over its
// record. A rule set is surveyed once per change and at most daily, an ending's evidence is looked
// at daily, and a run without an answer waits longer each time, so one that always fails costs
// little and is still tried.
import type {
  KnowledgeRuleReviewAttempt,
  KnowledgeRuleReviewEnding,
  KnowledgeRuleReviewOverlap,
  KnowledgeRuleReviewState,
} from "./knowledge-rule-review-record.js";

const HOUR = 60 * 60 * 1000;
const SURVEY_INTERVAL = 24 * HOUR;
const EVIDENCE_INTERVAL = 24 * HOUR;
const FIRST_RETRY = 6 * HOUR;
const LONGEST_RETRY = 7 * 24 * HOUR;

const past = (at: string, wait: number, now: Date) => now.getTime() - Date.parse(at) >= wait;

function retryDue(attempt: KnowledgeRuleReviewAttempt, now: Date): boolean {
  return past(attempt.at, Math.min(FIRST_RETRY * 2 ** (attempt.failures - 1), LONGEST_RETRY), now);
}

/** An overlap is judged once for the two texts it was named on. */
export function knowledgeRuleOverlapDue(overlap: KnowledgeRuleReviewOverlap, now: Date): boolean {
  const { checked } = overlap;
  return checked === null || (checked.failures > 0 && retryDue(checked, now));
}

/** Whether the project is looked at for an ending; whether it is asked about depends on what is new. */
export function knowledgeRuleEndingDue(ending: KnowledgeRuleReviewEnding, now: Date): boolean {
  const { checked, lookedAt } = ending;
  if (checked !== null && checked.failures > 0) return retryDue(checked, now);
  return lookedAt === null || past(lookedAt, EVIDENCE_INTERVAL, now);
}

export function knowledgeRuleSurveyDue(
  survey: KnowledgeRuleReviewState["survey"],
  digest: string,
  now: Date,
): boolean {
  if (survey === null) return true;
  if (survey.failures > 0) return retryDue(survey, now);
  return survey.digest !== digest && past(survey.at, SURVEY_INTERVAL, now);
}

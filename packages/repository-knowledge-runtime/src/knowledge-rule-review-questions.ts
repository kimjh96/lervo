// The questions of the rule review (rule lifecycle, "The rule review"): two standing rules that
// overlap, a request that may have ended, and the survey that names both. Each reads what it needs,
// asks one check, and stores what that check decided. When they run, and what is recorded of each,
// is the cycle's (`knowledge-rule-review-cycle.ts`).
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  decideKnowledgeRuleEnding,
  decideStandingRulePair,
  generatedRulePath,
  knowledgeRuleDeliveredText,
  knowledgeRuleEndingInstruction,
  knowledgeRuleEndingRequest,
  knowledgeRuleStatementOrder,
  knowledgeRuleSurveyDigest,
  knowledgeRuleSurveyInstruction,
  knowledgeRuleSurveyRequest,
  normalizedRuleText,
  parseKnowledgeRuleEndingResponse,
  parseKnowledgeRuleSurveyResponse,
  sha256,
  type KnowledgeRuleStatementTime,
  type KnowledgeRuleSurveySubject,
} from "@lervo/repository-knowledge";

import {
  generatedRuleIdOf,
  storeInstructionPlanning,
  type StoreInstructionPlanning,
} from "./instruction-store-planning.js";
import { checkOlderRules } from "./knowledge-rule-conflict-check.js";
import { knowledgeRuleSentencesOver, quoteIsOver } from "./knowledge-rule-holds-now.js";
import {
  isoDay,
  type knowledgeRuleEndingEvidenceReader,
} from "./knowledge-rule-ending-evidence.js";
import {
  knowledgeRuleEndingKey,
  knowledgeRuleOverlapKey,
  withKnowledgeRuleSurvey,
  type KnowledgeRuleReviewAttempt,
  type KnowledgeRuleReviewEnding,
  type KnowledgeRuleReviewOverlap,
  type KnowledgeRuleReviewState,
} from "./knowledge-rule-review-record.js";
import {
  writeKnowledgeRuleEnding,
  writeKnowledgeRuleOverlap,
  type KnowledgeRuleReviewWritten,
} from "./knowledge-rule-review-write.js";
import type { KnowledgeRuleScopeAsk } from "./knowledge-rule-scope-derive.js";
import { knowledgeRuleStatementTimes } from "./knowledge-rule-statement-time.js";
import { knowledgeRulesTakenBack } from "./knowledge-rule-taken-back.js";
import { readKnowledgeStore } from "./knowledge-store.js";

const NOT_APPLIED = "not_applied";
const ALREADY_OVER = "already_over";

/** The rules in force as one question of the review reads them. */
export interface ReviewedRules {
  planning: StoreInstructionPlanning;
  texts: ReadonlyMap<string, string>;
  contentHashes: ReadonlyMap<string, string>;
}

/** The rules with what only a question needs, so a cycle with nothing due reads neither. */
export interface QuestionedRules extends ReviewedRules {
  statedAt: ReadonlyMap<string, KnowledgeRuleStatementTime | null>;
  takenBack: ReadonlySet<string>;
}

/** What one question came to: its outcome for the record, and the version it stored, if any. */
export type Answered =
  { status: "deferred" } | { status: "answered"; outcome: string; version: number | null };

export async function reviewedRules(store: KnowledgeStoreStorage): Promise<ReviewedRules | null> {
  const planning = await storeInstructionPlanning(store);
  if (planning === null) return null;
  const texts = new Map(
    planning.rules.map(({ path, content }) => [generatedRuleIdOf(path)!, content] as const),
  );
  return {
    planning,
    texts,
    contentHashes: new Map([...texts].map(([ruleId, text]) => [ruleId, sha256(text)])),
  };
}

export async function questionedRules(
  root: string,
  store: KnowledgeStoreStorage,
  rules: ReviewedRules,
): Promise<QuestionedRules> {
  const ledger = readKnowledgeStore(store);
  return {
    ...rules,
    statedAt: await knowledgeRuleStatementTimes(root, ledger, [...rules.texts.keys()]),
    takenBack: await knowledgeRulesTakenBack(root, store, ledger),
  };
}

function surveySubjects(
  rules: ReviewedRules,
  statedAt: QuestionedRules["statedAt"],
): KnowledgeRuleSurveySubject[] {
  return [...rules.texts].map(([ruleId, text]) => {
    const at = statedAt.get(ruleId) ?? null;
    return {
      ruleId,
      statedOn: at === null ? null : isoDay(at.latest),
      text: knowledgeRuleDeliveredText(text),
      note: rules.planning.partsNote(generatedRulePath(ruleId)),
    };
  });
}

const settled = (outcome: string, written?: KnowledgeRuleReviewWritten): Answered => ({
  status: "answered",
  outcome: written?.outcome === "not_applied" ? NOT_APPLIED : outcome,
  version: written?.outcome === "stored" ? written.version : null,
});

/** The review of one repository in one cycle. */
export interface Review {
  root: string;
  store: KnowledgeStoreStorage;
  ask: KnowledgeRuleScopeAsk;
  now: Date;
}

async function checkOverlap(
  review: Review,
  rules: QuestionedRules,
  overlap: KnowledgeRuleReviewOverlap,
): Promise<Answered> {
  const [left, right] = overlap.rules.map((rule) => ({
    ...rule,
    statedAt: rules.statedAt.get(rule.ruleId) ?? null,
  })) as [
    { ruleId: string; contentHash: string; statedAt: KnowledgeRuleStatementTime | null },
    { ruleId: string; contentHash: string; statedAt: KnowledgeRuleStatementTime | null },
  ];
  const order = knowledgeRuleStatementOrder(left, right);
  if (order === null) return settled("order_unknown");
  const { older, newer } = order;
  if (rules.takenBack.has(older.ruleId)) return settled("taken_back");
  const { planning } = rules;
  const checked = await checkOlderRules<"repeats_in_part" | "nothing_shown">({
    newer: {
      ruleId: newer.ruleId,
      text: rules.texts.get(newer.ruleId)!,
      partsNote: planning.partsNote(generatedRulePath(newer.ruleId)),
    },
    subjects: { heldPaths: [generatedRulePath(older.ruleId)], endingPaths: [], store: planning },
    ask: review.ask,
    decide: (pair) => {
      const decided = decideStandingRulePair(pair);
      return decided.outcome === "decided"
        ? decided.decision
        : { kind: "kept", reason: decided.reason };
    },
  });
  if (checked.status === "deferred") return checked;
  // A rule the older one had replaced holds again when it ends, so an unjudged one stops the whole
  // decision: nothing is stored until each of them has an answer.
  const unanswered = checked.kept.filter(({ reason }) => reason === "check_failed");
  if (unanswered.length > 0)
    throw new Error(
      `The rule review has no answer on ${unanswered.map(({ ruleId }) => ruleId).join(", ")} against ${newer.ruleId}.`,
    );
  const kept = checked.kept.find(({ ruleId }) => ruleId === older.ruleId);
  if (kept !== undefined) return settled(kept.reason);
  const written = await writeKnowledgeRuleOverlap(review.store, {
    root: review.root,
    newer,
    olderRuleId: older.ruleId,
    supersedes: checked.supersedes,
    replacedParts: checked.replacedParts,
    now: review.now,
  });
  const whole = checked.supersedes.find(({ ruleId }) => ruleId === older.ruleId);
  return settled(whole?.reason ?? "replaced_part", written);
}

type EndingAnswered = Answered &
  Partial<Pick<KnowledgeRuleReviewEnding, "evidenceDigest" | "commitsLooked">>;

async function checkEnding(
  review: Review,
  rules: QuestionedRules,
  ending: KnowledgeRuleReviewEnding,
  evidenceOf: ReturnType<typeof knowledgeRuleEndingEvidenceReader>,
): Promise<EndingAnswered> {
  const { candidate, contentHash } = ending;
  const statedAt = rules.statedAt.get(candidate.ruleId) ?? null;
  if (statedAt === null) return settled("statement_time_unknown");
  if (rules.takenBack.has(candidate.ruleId)) return settled("taken_back");
  const stored = rules.texts.get(candidate.ruleId)!;
  const ledger = readKnowledgeStore(review.store);
  const over = await knowledgeRuleSentencesOver(review.store, ledger, candidate.ruleId, stored);
  // No evidence is kept, so a sentence that holds again is judged on all of it.
  if (quoteIsOver(candidate.quote, over)) return settled(ALREADY_OVER);
  const evidence = await evidenceOf(candidate, statedAt, ending.commitsLooked);
  const { digest: evidenceDigest, commitsLooked, facts } = evidence;
  const looked = { evidenceDigest, commitsLooked };
  if (evidenceDigest === ending.evidenceDigest)
    return { ...settled(ending.checked?.outcome ?? "nothing_new"), ...looked };
  // Today's date alone shows an ending only when the rule named the day.
  if (facts.length === 1 && !evidence.deadlinePassed)
    return { ...settled("no_evidence"), ...looked };
  const text = knowledgeRuleDeliveredText(stored);
  const answer = await review.ask({
    stage: "check",
    systemPrompt: knowledgeRuleEndingInstruction,
    request: knowledgeRuleEndingRequest({ text, candidate, facts }),
  });
  if (answer.status === "deferred") return { status: "deferred" };
  if (answer.status === "failed")
    throw new Error(`The rule review has no answer on an ending of ${candidate.ruleId}.`);
  const decided = decideKnowledgeRuleEnding({
    text,
    candidate,
    facts,
    verdict: parseKnowledgeRuleEndingResponse(answer.value),
  });
  if (decided.outcome === "stands") return { ...settled(decided.reason), ...looked };
  const { decision } = decided;
  if (
    decision.kind === "ended_part" &&
    decision.part.sentences.every((sentence) => over.has(normalizedRuleText(sentence)))
  )
    return { ...settled(ALREADY_OVER), ...looked };
  const written = await writeKnowledgeRuleEnding(review.store, {
    root: review.root,
    ruleId: candidate.ruleId,
    contentHash,
    decision,
    now: review.now,
  });
  return {
    ...settled(decision.kind === "ended_part" ? "ended_part" : "ended", written),
    ...looked,
  };
}

/** What the last survey is compared with to know whether the rules changed since. */
export function reviewedRulesDigest(rules: ReviewedRules): string {
  return knowledgeRuleSurveyDigest(surveySubjects(rules, new Map()));
}

/** One question of the review: whether it is still asked, how it is answered, and its record. */
export interface Question {
  ask(rules: QuestionedRules): Promise<Answered>;
  previous: KnowledgeRuleReviewAttempt | null;
  record(
    state: KnowledgeRuleReviewState,
    attempt: KnowledgeRuleReviewAttempt | null,
    answer?: Answered,
  ): KnowledgeRuleReviewState;
  current(rules: ReviewedRules): boolean;
}

export function overlapQuestion(review: Review, overlap: KnowledgeRuleReviewOverlap): Question {
  const key = knowledgeRuleOverlapKey(overlap);
  return {
    previous: overlap.checked,
    ask: (rules) => checkOverlap(review, rules, overlap),
    current: ({ contentHashes }) =>
      overlap.rules.every(({ ruleId, contentHash }) => contentHashes.get(ruleId) === contentHash),
    record: (state, checked) => ({
      ...state,
      overlaps: state.overlaps.map((entry) =>
        knowledgeRuleOverlapKey(entry) === key ? { ...entry, checked } : entry,
      ),
    }),
  };
}

export function endingQuestion(
  review: Review,
  ending: KnowledgeRuleReviewEnding,
  evidenceOf: ReturnType<typeof knowledgeRuleEndingEvidenceReader>,
): Question {
  const key = knowledgeRuleEndingKey(ending);
  return {
    previous: ending.checked,
    ask: (rules) => checkEnding(review, rules, ending, evidenceOf),
    current: ({ contentHashes }) =>
      contentHashes.get(ending.candidate.ruleId) === ending.contentHash,
    record: (state, checked, answer) => ({
      ...state,
      endings: state.endings.map((entry) =>
        knowledgeRuleEndingKey(entry) !== key
          ? entry
          : answer?.status === "answered"
            ? {
                ...entry,
                checked,
                lookedAt: review.now.toISOString(),
                evidenceDigest: (answer as EndingAnswered).evidenceDigest ?? null,
                commitsLooked: (answer as EndingAnswered).commitsLooked ?? null,
              }
            : { ...entry, checked },
      ),
    }),
  };
}

export function surveyQuestion(
  review: Review,
  rules: QuestionedRules,
  survey: KnowledgeRuleReviewState["survey"],
): Question {
  const subjects = surveySubjects(rules, rules.statedAt);
  const digest = knowledgeRuleSurveyDigest(subjects);
  let named: ReturnType<typeof parseKnowledgeRuleSurveyResponse> | undefined;
  return {
    previous: survey,
    current: () => true,
    ask: async () => {
      const answer = await review.ask({
        stage: "derive",
        systemPrompt: knowledgeRuleSurveyInstruction,
        request: knowledgeRuleSurveyRequest(subjects),
      });
      if (answer.status === "deferred") return { status: "deferred" };
      if (answer.status === "failed") throw new Error("The rule review's survey has no answer.");
      named = parseKnowledgeRuleSurveyResponse(answer.value, subjects);
      return settled("surveyed");
    },
    record: (state, attempt) => ({
      ...(named === undefined ? state : withKnowledgeRuleSurvey(state, named, rules.contentHashes)),
      // A survey put off leaves the record as it was, the set it last read included.
      survey:
        attempt === null
          ? null
          : { ...attempt, digest: attempt === survey ? survey.digest : digest },
    }),
  };
}

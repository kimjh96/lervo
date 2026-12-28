// Rule lifecycle, "The rule review", in the knowledge resident: the step that looks at standing
// rules when nobody stated a new one. A survey reads the rules in force together and names the pairs
// that overlap and the requests that end; each is then checked on its own, with the two texts or
// with what the project shows, and only a check changes a rule. A call that cannot run now stops the
// step and records nothing; one that fails is recorded and does not stop the others.
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { openKnowledgeStoreStorage, type KnowledgeStoreStorage } from "@lervo/project-storage";

import { detachedRunFailureCode } from "./detached-run-failures.js";
import type { InstructionCaptureContext } from "./instruction-capture-assessment.js";
import { knowledgeRuleEndingEvidenceReader } from "./knowledge-rule-ending-evidence.js";
import { governedKnowledgeRuleReviewAsk } from "./knowledge-rule-review-ask.js";
import {
  knowledgeRuleEndingDue,
  knowledgeRuleOverlapDue,
  knowledgeRuleSurveyDue,
} from "./knowledge-rule-review-due.js";
import {
  endingQuestion,
  overlapQuestion,
  questionedRules,
  reviewedRules,
  reviewedRulesDigest,
  surveyQuestion,
  type Answered,
  type QuestionedRules,
  type Review,
} from "./knowledge-rule-review-questions.js";
import {
  currentKnowledgeRuleReviewState,
  type KnowledgeRuleReviewAttempt,
} from "./knowledge-rule-review-record.js";
import {
  readKnowledgeRuleReviewState,
  updateKnowledgeRuleReviewState,
} from "./knowledge-rule-review-state.js";
import type { KnowledgeRuleScopeAsk } from "./knowledge-rule-scope-derive.js";
import { knowledgeStoreWritable } from "./knowledge-store-writability.js";
import { readActiveWorkLedger, WorkRecordsInactiveError } from "./work-record-store.js";

const run = promisify(execFile);
/** Provider calls after which no further question is started; the rest wait for the next cycle. */
const CALLS_PER_CYCLE = 4;
const FAILED = "failed";

export type KnowledgeRuleReviewCycleResult =
  | { status: "unavailable" | "idle" }
  | {
      status: "completed";
      /** Provider calls answered or failed. */
      calls: number;
      /** Decisions stored: a rule, or part of one, that no longer holds. */
      changed: number;
      /** Questions still due: a call was deferred, or the cycle was full. */
      waiting: number;
      version: number | null;
    };

async function headOf(root: string): Promise<string> {
  const { stdout } = await run("git", ["-C", root, "rev-parse", "HEAD"], { encoding: "utf8" });
  return stdout.trim();
}

/** The closed work an ending is judged with, or null where the repository keeps no work records. */
function workOf(context: InstructionCaptureContext) {
  try {
    return readActiveWorkLedger(context.storage);
  } catch (error) {
    if (error instanceof WorkRecordsInactiveError) return null;
    throw error;
  }
}

/** What the step fails with: its one failure, or every one of them when several questions failed. */
function failureOf(failures: readonly unknown[]): unknown {
  if (failures.length === 1) return failures[0];
  const said = failures.map((failure) => detachedRunFailureCode(failure));
  return new AggregateError(failures, said.join(" "));
}

export async function runKnowledgeRuleReviewCycle(
  context: InstructionCaptureContext,
  options: {
    openStore?: (root: string) => Promise<KnowledgeStoreStorage>;
    /** The provider call; the resident's governed one unless a test supplies another. */
    ask?: KnowledgeRuleScopeAsk;
  } = {},
): Promise<KnowledgeRuleReviewCycleResult> {
  const root = context.storage.paths.repositoryRoot;
  const store = await (options.openStore ?? openKnowledgeStoreStorage)(root);
  try {
    if (!knowledgeStoreWritable(store)) return { status: "unavailable" };
    const inForce = await reviewedRules(store);
    if (inForce === null || inForce.texts.size === 0) return { status: "idle" };
    const now = context.now();
    const state = currentKnowledgeRuleReviewState(
      await readKnowledgeRuleReviewState(root),
      inForce.contentHashes,
    );
    const overlaps = state.overlaps.filter((overlap) => knowledgeRuleOverlapDue(overlap, now));
    const endings = state.endings.filter((ending) => knowledgeRuleEndingDue(ending, now));
    const surveyDue = knowledgeRuleSurveyDue(state.survey, reviewedRulesDigest(inForce), now);
    if (overlaps.length === 0 && endings.length === 0 && !surveyDue) return { status: "idle" };

    let rules = await questionedRules(root, store, inForce);
    const head = await headOf(root);
    const governed = options.ask ?? governedKnowledgeRuleReviewAsk(context, head);
    let calls = 0;
    const review: Review = {
      root,
      store,
      now,
      ask: async (call) => {
        const answer = await governed(call);
        if (answer.status !== "deferred") calls += 1;
        return answer;
      },
    };
    const evidenceOf = knowledgeRuleEndingEvidenceReader({
      root,
      head,
      now,
      work: endings.length === 0 ? null : workOf(context),
    });
    const questions = [
      ...overlaps.map((overlap) => overlapQuestion(review, overlap)),
      ...endings.map((ending) => endingQuestion(review, ending, evidenceOf)),
      ...(surveyDue ? [surveyQuestion(review, rules, state.survey)] : []),
    ];
    const failures: unknown[] = [];
    let changed = 0;
    let version: number | null = null;
    let done = 0;
    for (const question of questions) {
      if (calls >= CALLS_PER_CYCLE) break;
      const { contentHashes }: QuestionedRules = rules;
      const record = (attempt: KnowledgeRuleReviewAttempt | null, answer?: Answered) =>
        updateKnowledgeRuleReviewState(root, (latest) =>
          question.record(currentKnowledgeRuleReviewState(latest, contentHashes), attempt, answer),
        );
      if (!question.current(rules)) {
        done += 1;
        continue;
      }
      const at = now.toISOString();
      // Recorded as failed before any call: one whose answer cannot be stored waits like the others.
      await record({ at, outcome: FAILED, failures: (question.previous?.failures ?? 0) + 1 });
      let answer: Answered;
      try {
        answer = await question.ask(rules);
      } catch (error) {
        failures.push(error);
        done += 1;
        continue;
      }
      if (answer.status === "deferred") {
        await record(question.previous);
        break;
      }
      await record({ at, outcome: answer.outcome, failures: 0 }, answer);
      done += 1;
      if (answer.version === null) continue;
      changed += 1;
      version = answer.version;
      const next = await reviewedRules(store);
      if (next === null) break;
      rules = await questionedRules(root, store, next);
    }
    if (failures.length > 0) throw failureOf(failures);
    return { status: "completed", calls, changed, waiting: questions.length - done, version };
  } finally {
    await store.close();
  }
}

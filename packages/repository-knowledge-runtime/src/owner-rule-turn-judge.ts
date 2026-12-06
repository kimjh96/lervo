// ADR-0738, "Two calls, and code that holds them to the turn": one turn's judgment and the checks
// of the violations it names, run in parallel. The caller supplies the provider call, so a `Stop`'s
// call within its time left and the resident's idle call run the same judgment.
import {
  canonicalJson,
  decideOwnerRuleTurn,
  ownerRuleTurnCheckInstruction,
  ownerRuleTurnCheckRequest,
  ownerRuleTurnJudgmentInstruction,
  ownerRuleTurnJudgmentRequest,
  ownerRuleTurnSuspects,
  parseOwnerRuleTurnCheck,
  parseOwnerRuleTurnJudgment,
  sha256,
  type OwnerRuleTurnAnswer,
  type OwnerRuleTurnEvidence,
  type OwnerRuleTurnRuleDecision,
  type OwnerRuleTurnSubject,
} from "@lervo/repository-knowledge";
import type { ProviderJsonRequest } from "@lervo/schemas";

import type {
  TurnJudgmentUncheckedReason,
  TurnJudgmentViolation,
} from "./owner-rule-turn-judgments.js";

/** A call's answer, or why there is none. */
export type OwnerRuleTurnCallAnswer =
  { status: "answered"; value: unknown } | { status: "failed"; reason: "call_failed" | "timeout" };

/** Runs one no-capability call in a fresh session, so the check never sees the judgment's. */
export type OwnerRuleTurnAsk = (call: {
  stage: "judge" | "check";
  systemPrompt: string;
  request: ProviderJsonRequest;
}) => Promise<OwnerRuleTurnCallAnswer>;

export type OwnerRuleTurnJudgment =
  | {
      status: "judged";
      rules: OwnerRuleTurnRuleDecision[];
      violations: TurnJudgmentViolation[];
    }
  | { status: "unchecked"; reason: TurnJudgmentUncheckedReason };

const digest = (value: unknown) => sha256(canonicalJson(value));

/**
 * Judges one turn against `rules`. A judgment call that fails or answers outside its contract
 * leaves the turn unchecked; a check that fails leaves its rule unchecked, never kept or violated.
 */
export async function judgeOwnerRuleTurn(input: {
  rules: readonly OwnerRuleTurnSubject[];
  evidence: OwnerRuleTurnEvidence;
  ask: OwnerRuleTurnAsk;
}): Promise<OwnerRuleTurnJudgment> {
  // A turn given no rules has nothing to judge, so no call is made for it.
  if (input.rules.length === 0) return { status: "judged", rules: [], violations: [] };
  const judged = await input.ask({
    stage: "judge",
    systemPrompt: ownerRuleTurnJudgmentInstruction,
    request: ownerRuleTurnJudgmentRequest({ rules: input.rules, evidence: input.evidence }),
  });
  if (judged.status !== "answered") return { status: "unchecked", reason: judged.reason };
  let answers: OwnerRuleTurnAnswer[];
  try {
    answers = parseOwnerRuleTurnJudgment(judged.value);
  } catch {
    return { status: "unchecked", reason: "response_invalid" };
  }
  const judgmentDigest = digest(judged.value);
  const suspects = ownerRuleTurnSuspects({ rules: input.rules, evidence: input.evidence, answers });
  const checks = await Promise.all(
    suspects.map(async (suspect) => {
      const answer = await input.ask({
        stage: "check",
        systemPrompt: ownerRuleTurnCheckInstruction,
        request: ownerRuleTurnCheckRequest({
          rule: input.rules[suspect.rule]!,
          kind: suspect.kind,
          text: suspect.text,
        }),
      });
      if (answer.status !== "answered") return null;
      try {
        return { verdict: parseOwnerRuleTurnCheck(answer.value), digest: digest(answer.value) };
      } catch {
        return null;
      }
    }),
  );
  const decision = decideOwnerRuleTurn({
    rules: input.rules,
    answers,
    suspects,
    verdicts: checks.map((check) => check?.verdict ?? null),
  });
  const checkDigests = new Map(
    suspects.map((suspect, at) => [
      `${input.rules[suspect.rule]!.ruleId}\0${suspect.kind}\0${suspect.index}\0${suspect.quote}`,
      checks[at]?.digest ?? "",
    ]),
  );
  return {
    status: "judged",
    rules: decision.rules,
    violations: decision.confirmed.map((violation) => ({
      ...violation,
      judgmentDigest,
      checkDigest:
        checkDigests.get(
          `${violation.ruleId}\0${violation.kind}\0${violation.index}\0${violation.quote}`,
        ) ?? "",
    })),
  };
}

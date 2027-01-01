// ADR-0738, "Two calls, and code that holds them to the turn": one turn's judgment and the checks
// of the violations it names, run in parallel. The caller supplies the provider call, so a `Stop`'s
// call within its time left and the resident's idle call run the same judgment.
import {
  canonicalJson,
  decideOwnerRuleTurn,
  ownerRuleTurnCheckInstruction,
  ownerRuleTurnCheckInTurnInstruction,
  ownerRuleTurnCheckInTurnRequest,
  ownerRuleTurnCheckRequest,
  ownerRuleTurnJudgmentInstruction,
  ownerRuleTurnJudgmentRequest,
  ownerRuleTurnSuspects,
  parseOwnerRuleTurnCheck,
  parseOwnerRuleTurnCheckInTurn,
  parseOwnerRuleTurnJudgment,
  parseTurnPromiseCheck,
  parseTurnPromiseOlderWork,
  parseTurnPromiseSecondCheck,
  sha256,
  TURN_CHECK_WHY_CHARACTERS,
  TURN_PROMISE_OTHERS_SHOWN,
  TURN_PROMISE_REQUIREMENT_ID,
  turnPromiseCheckInstruction,
  turnPromiseCheckRequest,
  turnPromiseCheckWork,
  turnPromiseOlderWork,
  turnPromiseOlderWorkInstruction,
  turnPromiseOlderWorkRequest,
  turnPromiseOthersWork,
  turnPromiseOthersWorkInstruction,
  type OwnerRuleTurnAnswer,
  type OwnerRuleTurnEvidence,
  type OwnerRuleTurnRuleDecision,
  type OwnerRuleTurnSubject,
  type OwnerRuleTurnSuspect,
} from "@lervo/repository-knowledge";
import type { ProviderJsonUsage } from "@lervo/repository-knowledge-compiler";
import type { ProviderJsonRequest } from "@lervo/schemas";

import type { TurnEvidencePlaces } from "./owner-rule-turn-evidence.js";
import type {
  TurnJudgmentEntry,
  TurnJudgmentUncheckedReason,
  TurnJudgmentViolation,
} from "./owner-rule-turn-judgments.js";

/**
 * A call's answer, or why there is none. `usage` is what the provider reported for the call, null
 * when it reported none, and absent where the caller's own ledger records it, as the resident's
 * does. `notCalled` marks a call whose time was over before the provider was called.
 */
export type OwnerRuleTurnCallAnswer =
  | { status: "answered"; value: unknown; usage?: ProviderJsonUsage | null }
  | { status: "failed"; reason: "call_failed" | "timeout"; notCalled?: true };

/**
 * Runs one no-capability call in a fresh session, so the check never sees the judgment's. `tier` is
 * the provider's tier the question was measured on, where that is not the caller's own; a provider
 * that names no such model answers on the caller's.
 */
export type OwnerRuleTurnAsk = (call: {
  stage: "judge" | "check";
  tier?: "strong";
  systemPrompt: string;
  request: ProviderJsonRequest;
}) => Promise<OwnerRuleTurnCallAnswer>;

export type OwnerRuleTurnJudgment =
  | {
      status: "judged";
      rules: OwnerRuleTurnRuleDecision[];
      violations: TurnJudgmentViolation[];
      /**
       * Every promise of the last message its check confirmed. `violations` names a rule once in a
       * message, so it holds only the first of them.
       */
      promises: string[];
      /** Where the judged words are in the transcript; null when none was read (ADR-0854). */
      places: TurnEvidencePlaces | null;
    }
  | { status: "unchecked"; reason: TurnJudgmentUncheckedReason };

const digest = (value: unknown) => sha256(canonicalJson(value));

/** What a check's answer comes to; `why` is null when it gave no reason. */
interface Checked {
  verdict: "violation" | "no_violation";
  digest: string;
  why: string | null;
}
/** Null when the check did not finish. */
type CheckResult = Checked | null;

/** The reason a check gave, cut to what its contract asks for; null for none. */
function whyOf(value: unknown): string | null {
  const why = (value as { why?: unknown } | null)?.why;
  return typeof why === "string" && why.trim() !== ""
    ? why.trim().slice(0, TURN_CHECK_WHY_CHARACTERS)
    : null;
}

/** What `read` makes of a call's answer; null when it did not finish or broke its contract. */
async function answered<T>(
  asked: ReturnType<OwnerRuleTurnAsk>,
  read: (value: unknown) => T,
): Promise<T | null> {
  const answer = await asked;
  if (answer.status !== "answered") return null;
  try {
    return read(answer.value);
  } catch {
    return null;
  }
}

function checked(
  asked: ReturnType<OwnerRuleTurnAsk>,
  verdictOf: (value: unknown) => "violation" | "no_violation",
): Promise<CheckResult> {
  return answered(asked, (value) => ({
    verdict: verdictOf(value),
    digest: digest(value),
    why: whyOf(value),
  }));
}

/**
 * The records of `records` a search names for the promise, on the caller's tier; none, with no
 * call, when there are none to search. Null when the search did not finish.
 */
async function searchedWork(
  ask: OwnerRuleTurnAsk,
  systemPrompt: string,
  { lastMessage, quote }: { lastMessage: string; quote: string },
  records: OwnerRuleTurnEvidence["openWork"],
): Promise<OwnerRuleTurnEvidence["openWork"] | null> {
  if (records.length === 0) return [];
  return answered(
    ask({
      stage: "check",
      systemPrompt,
      request: turnPromiseOlderWorkRequest({ lastMessage, quote, olderWork: records }),
    }),
    (value) => parseTurnPromiseOlderWork(value, records),
  );
}

/**
 * Whether `quote` of the last message promises work that none of `openWork` covers (ADR-0747). The
 * check reads a bounded list, on the strong tier, where it was measured (ADR-1131). An agent with
 * more records has the older ones searched first, on the caller's tier, and the check reads the
 * ones that search names too (ADR-1138). A promise it would confirm is read once more beside other
 * agents' records, and stands unless one of those covers it (ADR-1198). A search or a check that
 * did not finish leaves the promise unchecked.
 */
export async function checkTurnPromise(
  ask: OwnerRuleTurnAsk,
  promise: Parameters<typeof turnPromiseCheckRequest>[0],
): Promise<CheckResult> {
  const { lastMessage } = promise;
  const read = (
    openWork: OwnerRuleTurnEvidence["openWork"],
    verdictOf: (value: unknown) => Checked["verdict"],
  ) =>
    checked(
      ask({
        stage: "check",
        tier: "strong",
        systemPrompt: turnPromiseCheckInstruction,
        request: turnPromiseCheckRequest({ ...promise, openWork }),
      }),
      verdictOf,
    );
  const older = await searchedWork(
    ask,
    turnPromiseOlderWorkInstruction,
    promise,
    turnPromiseOlderWork(lastMessage, promise.openWork),
  );
  if (older === null) return null;
  const own = [...turnPromiseCheckWork(lastMessage, promise.openWork), ...older];
  const first = await read(own, (value) => parseTurnPromiseCheck(value, own));
  const others = turnPromiseOthersWork(lastMessage, promise.openWork);
  if (first?.verdict !== "violation" || others.length === 0) return first;
  const named = await searchedWork(ask, turnPromiseOthersWorkInstruction, promise, others);
  if (named === null) return null;
  const added = [...new Set([...others.slice(0, TURN_PROMISE_OTHERS_SHOWN), ...named])];
  const second = await read([...own, ...added], (value) =>
    parseTurnPromiseSecondCheck(value, added),
  );
  // A break that stands keeps the answer that confirmed it, with its reason.
  return second?.verdict === "violation" ? first : second;
}

/**
 * One suspected break's check. A turn that ended and was read whole is checked in that turn, on the
 * strong tier, where it was measured (ADR-1133). Any other stretch is checked by the item alone:
 * what the stretch leaves out would read as left undone.
 */
function checkSuspect(
  ask: OwnerRuleTurnAsk,
  rule: OwnerRuleTurnSubject,
  suspect: OwnerRuleTurnSuspect,
  evidence: OwnerRuleTurnEvidence,
): Promise<CheckResult> {
  const { kind, text, quote } = suspect;
  const { asked } = evidence;
  if (rule.ruleId === TURN_PROMISE_REQUIREMENT_ID)
    return checkTurnPromise(ask, { lastMessage: text, quote, openWork: evidence.openWork });
  if (asked === undefined || evidence.earlierTurnNotRead || evidence.turnRunning === true)
    return checked(
      ask({
        stage: "check",
        systemPrompt: ownerRuleTurnCheckInstruction,
        request: ownerRuleTurnCheckRequest({ rule, kind, text }),
      }),
      parseOwnerRuleTurnCheck,
    );
  return checked(
    ask({
      stage: "check",
      tier: "strong",
      systemPrompt: ownerRuleTurnCheckInTurnInstruction,
      request: ownerRuleTurnCheckInTurnRequest({ rule, kind, text, quote, asked, evidence }),
    }),
    parseOwnerRuleTurnCheckInTurn,
  );
}

/**
 * Judges one turn against `rules`. A judgment call that fails or answers outside its contract
 * leaves the turn unchecked; a check that fails leaves its rule unchecked, never kept or violated.
 */
export async function judgeOwnerRuleTurn(input: {
  rules: readonly OwnerRuleTurnSubject[];
  /** `places`, when given, names where each violation's words are; the judge never reads it. */
  evidence: OwnerRuleTurnEvidence & { places?: TurnEvidencePlaces | null };
  ask: OwnerRuleTurnAsk;
  /**
   * `parallel`, for a `Stop` that has one deadline for all of them; `sequential`, for a caller
   * whose host admits one call at a time, such as the resident.
   */
  checks?: "parallel" | "sequential";
}): Promise<OwnerRuleTurnJudgment> {
  // A turn given no rules has nothing to judge, so no call is made for it.
  const places = input.evidence.places ?? null;
  if (input.rules.length === 0)
    return { status: "judged", rules: [], violations: [], promises: [], places };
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
  const isPromise = (suspect: (typeof suspects)[number]) =>
    input.rules[suspect.rule]!.ruleId === TURN_PROMISE_REQUIREMENT_ID;
  const check = (suspect: (typeof suspects)[number]) =>
    checkSuspect(input.ask, input.rules[suspect.rule]!, suspect, input.evidence);
  const checks: CheckResult[] = [];
  if (input.checks === "sequential")
    for (const suspect of suspects) checks.push(await check(suspect));
  else checks.push(...(await Promise.all(suspects.map(check))));
  const decision = decideOwnerRuleTurn({
    rules: input.rules,
    answers,
    suspects,
    verdicts: checks.map((result) => result?.verdict ?? null),
  });
  const checkOf = new Map(
    suspects.map((suspect, at) => [
      `${input.rules[suspect.rule]!.ruleId}\0${suspect.kind}\0${suspect.index}\0${suspect.quote}`,
      checks[at],
    ]),
  );
  const placeOf = (violation: (typeof decision.confirmed)[number]) => {
    const at = places?.[`${violation.kind}s` as const][violation.index];
    return typeof at === "number" ? { at } : {};
  };
  return {
    status: "judged",
    rules: decision.rules,
    violations: decision.confirmed.map((violation) => {
      const { ruleId, kind, index, quote } = violation;
      const check = checkOf.get(`${ruleId}\0${kind}\0${index}\0${quote}`);
      return {
        ...violation,
        ...placeOf(violation),
        judgmentDigest,
        checkDigest: check?.digest ?? "",
        ...(check?.why ? { why: check.why } : {}),
      };
    }),
    promises: suspects.flatMap((suspect, at) =>
      isPromise(suspect) && checks[at]?.verdict === "violation" ? [suspect.quote] : [],
    ),
    places,
  };
}

/** One judgment of a turn's stretch: the result, where the stretch ends, and what it was read on. */
export interface TurnRangeJudgment {
  judgment: OwnerRuleTurnJudgment;
  /** Where the stretch that was read ends, or null when none was read. */
  end: number | null;
  basis: "turn" | "last_message";
}

/**
 * The entry a judgment leaves. A judgment whose check of some rule did not finish leaves the turn
 * `unchecked` (`check_unfinished`), keeping each finished rule's result and every confirmed
 * violation, so the turn is judged again and counted until then; it never reads as kept. A
 * violation an earlier judgment of the turn confirmed stays, with its rule's `violated` result,
 * whatever this judgment answers for that rule: an independent check confirmed it, and judging the
 * same words again does not undo that. So a held turn judged again never loses the violation it was
 * held for. What this judgment confirms is added once for each message, action, or record: the quote is the
 * part of it the model chose, and may differ between judgments of the same words.
 */
export function judgedTurnEntry(
  entry: TurnJudgmentEntry,
  rules: readonly { ruleId: string; contentHash: string }[],
  result: TurnRangeJudgment,
  judge: TurnJudgmentEntry["judge"],
  now: Date,
): TurnJudgmentEntry {
  const transcript =
    entry.transcript === null || result.end === null
      ? entry.transcript
      : { ...entry.transcript, end: result.end };
  const { reason: _reason, ...base } = {
    ...entry,
    updatedAt: now.toISOString(),
    judge,
    basis: result.basis,
    transcript,
  };
  const confirmed = new Set(entry.violations.map((violation) => violation.ruleId));
  const unlessConfirmed = (ruleId: string) =>
    confirmed.has(ruleId) ? ("violated" as const) : ("unchecked" as const);
  if (result.judgment.status === "unchecked")
    return {
      ...base,
      status: "unchecked",
      reason: result.judgment.reason,
      rules: rules.map(({ ruleId, contentHash }) => ({
        ruleId,
        contentHash,
        result: unlessConfirmed(ruleId),
      })),
    };
  const hashes = new Map(rules.map((rule) => [rule.ruleId, rule.contentHash]));
  const judged = result.judgment.rules.map(({ ruleId, result: outcome }) => ({
    ruleId,
    contentHash: hashes.get(ruleId) ?? "",
    result: confirmed.has(ruleId) ? ("violated" as const) : outcome,
  }));
  // Every judgment of a turn reads the same stretch, from the start to the end its entry records:
  // a judgment shows the newest actions before the end, so a position names the same message, action,
  // or record in each only while the end stays the same.
  const violationKey = (violation: TurnJudgmentEntry["violations"][number]) =>
    `${violation.ruleId}\0${violation.kind}\0${violation.index}`;
  const kept = new Set(entry.violations.map(violationKey));
  const unfinished = judged.some((rule) => rule.result === "unchecked");
  return {
    ...base,
    ...(unfinished
      ? { status: "unchecked" as const, reason: "check_unfinished" as const }
      : { status: "judged" as const }),
    rules: judged,
    violations: [
      ...entry.violations,
      ...result.judgment.violations.filter((violation) => !kept.has(violationKey(violation))),
    ],
  };
}

// ADR-0938: when a rule stated again from words the owner said earlier must not come in force. The
// words are not new, so they may only take the place of the rule they came from: they never add a
// rule beside others, and never bring back one that was ended. A candidate can wait while the rules
// change, so intake and capture ask this when they plan, and every apply asks it again.
import { promisify } from "node:util";

import { execFile } from "@lervo/bounded-process";
import { EFFECT_NOTICE_REASON_LENGTH, recordEffectNotice } from "@lervo/project";
import {
  generatedRuleReader,
  listDurableInstructionCandidates,
  type DurableInstructionCandidateInspection,
  type DurableInstructionPlan,
  type DurableInstructionRestatedWords,
} from "@lervo/repository-knowledge";

import { repositoryCommittable } from "./checkout-base-branch.js";
import {
  resolveUnappliedCandidate,
  type AppliedDurableInstruction,
} from "./durable-instruction-resolution.js";
import { laterRulesById, type NamedLaterRule } from "./instruction-capture-later-rule.js";
import { markRestatementHeld } from "./instruction-capture-restatement.js";
import {
  newestSaidAt,
  readRuleSource,
  rulePathsSaidAfter,
  rulesSaidLater,
} from "./instruction-capture-rule-source.js";
import { generatedRuleIdOf, type StoreInstructionPlanning } from "./instruction-store-planning.js";
import {
  RESTATES_INACTIVE_RULE,
  ruleOverSince,
  SENTENCES_OVER_SINCE,
  sentencesOverSince,
} from "./rule-sentences-over.js";

const execute = promisify(execFile);
const HISTORY_TIMEOUT_MS = 60_000;

/** Why a waiting restatement is settled without coming in force. */
export type RestatementStop =
  /** The rule it restates was retired, superseded, or restated by another candidate meanwhile. */
  | "restated_rule_not_in_force"
  /** The words gave a rule that is out of force, which only new words of the owner's bring back. */
  | typeof RESTATES_INACTIVE_RULE
  /** The owner has since said a rule it would replace, in words later than its own. */
  | "later_owner_words_kept"
  /** The owner has since said a rule that the check of this one never compared it with. */
  | "later_owner_words_unchecked"
  /** Sentences of the rule, which keeps its state without them, ended or were replaced after its words. */
  | typeof SENTENCES_OVER_SINCE;

/** ADR-1084: why a restatement stops, with the owner's later rules that stop it. */
export interface StoppedRestatement {
  reasonId: RestatementStop;
  laterRules: NamedLaterRule[];
}

const STOP_EXPLANATIONS: Readonly<Record<RestatementStop, string>> = {
  restated_rule_not_in_force: "the rule it was to replace is no longer in force",
  [RESTATES_INACTIVE_RULE]: "that rule was ended before",
  later_owner_words_kept: "the owner stated the rule it was to replace again, in later words",
  later_owner_words_unchecked:
    "the owner stated another rule later, which its check had not compared it with",
  [SENTENCES_OVER_SINCE]:
    "some of its sentences ended or were replaced after those words, which do not bring them back",
};

const STATE_AGAIN =
  "state the rule again from new words of the owner's: lervo knowledge instruction intake";

/** What to do when the rule is still wanted. */
const STOP_REMEDIES: Readonly<Record<RestatementStop, string>> = {
  restated_rule_not_in_force: STATE_AGAIN,
  [RESTATES_INACTIVE_RULE]: STATE_AGAIN,
  later_owner_words_kept: STATE_AGAIN,
  later_owner_words_unchecked:
    "correct the rule again once the later rule is in force, so the check compares the two: lervo knowledge instruction intake, naming the rule in corrects",
  [SENTENCES_OVER_SINCE]: STATE_AGAIN,
};

/** How the reason ends when the notice has no room to name `count` more of the later rules. */
const unnamedLaterRules = (count: number): string => (count === 0 ? "" : `, and ${count} more`);

/**
 * The notice's reason: what stopped the rule, then as many later rules, each with its whole ID, as
 * the notice's length allows, then how many more there are. No ID is ever cut.
 */
function stoppedReason(stop: RestatementStop, ruleId: string, later: readonly string[]): string {
  const head = `${stop}: rule ${ruleId}, stated again from earlier words, was not put in force because ${STOP_EXPLANATIONS[stop]}`;
  for (let shown = later.length; shown > 0; shown -= 1) {
    const reason = `${head}: ${later.slice(0, shown).join(", ")}${unnamedLaterRules(later.length - shown)}`;
    if (reason.length <= EFFECT_NOTICE_REASON_LENGTH) return reason;
  }
  return head;
}

/** What a candidate that restates a rule keeps of its words, for each apply to compare again. */
export function restatedWordsOf(
  saidAt: string | null,
  /** The later rules whose text the check was given. */
  checkedLater: ReadonlyArray<{ path: string }>,
): DurableInstructionRestatedWords {
  return {
    saidAt,
    checkedLater: checkedLater.flatMap(({ path }) => generatedRuleIdOf(path) ?? []),
  };
}

/** Whether a commit the checkout's HEAD reaches ever held `path`; outside Git nothing is known. */
async function historyHeld(repositoryRoot: string, path: string): Promise<boolean> {
  if (!(await repositoryCommittable(repositoryRoot))) return false;
  // A failure is thrown: a rule whose past could not be read is not taken for one without a past.
  const { stdout } = await execute(
    "git",
    [
      "--no-optional-locks",
      "--literal-pathspecs",
      "-C",
      repositoryRoot,
      "log",
      "-1",
      "--full-history",
      "--format=%H",
      "HEAD",
      "--",
      path,
    ],
    { encoding: "utf8", timeout: HISTORY_TIMEOUT_MS, windowsHide: true },
  );
  return stdout.trim() !== "";
}

/**
 * Whether the rule at `path`, which is not in force, was in force before: the store holds it as
 * dormant, superseded, or retired, or its file was committed once and is gone. The files are asked
 * in both places, because a rule retired before the store took the rules is only in Git.
 */
export async function ruleOutOfForce(
  repositoryRoot: string,
  store: StoreInstructionPlanning | null,
  path: string,
): Promise<boolean> {
  if (store !== null && (await store.readTargetState(path)) !== null) return true;
  return historyHeld(repositoryRoot, path);
}

/**
 * The candidate's own record of its words. One stored before it was recorded has the time its source
 * keeps, and no rule counts as checked: what the check saw is not known.
 */
async function wordsOf(
  repositoryRoot: string,
  candidate: Pick<DurableInstructionCandidateInspection, "ruleId" | "restatedWords">,
): Promise<DurableInstructionRestatedWords> {
  if (candidate.restatedWords !== undefined) return candidate.restatedWords;
  const source = await readRuleSource(repositoryRoot, candidate.ruleId);
  return { saidAt: newestSaidAt(source?.messages ?? []), checkedLater: [] };
}

/**
 * The rules said after the words that are in force, may come back, or still wait to come in force,
 * and that no check compared with them. Counting the waiting ones makes the outcome the same in whichever
 * order the queue is applied.
 */
async function laterRulesUnchecked(
  repositoryRoot: string,
  words: DurableInstructionRestatedWords,
  targetPath: string,
  readRule: (path: string) => Promise<string | null>,
): Promise<string[]> {
  // The queue is read before the rules, so a rule applied in between is found in one or the other.
  const waiting = new Set(
    (await listDurableInstructionCandidates(repositoryRoot)).map((other) => other.targetPath),
  );
  const unchecked: string[] = [];
  for (const path of await rulePathsSaidAfter(repositoryRoot, words.saidAt)) {
    const ruleId = generatedRuleIdOf(path)!;
    if (path === targetPath || words.checkedLater.includes(ruleId)) continue;
    if (waiting.has(path) || (await readRule(path)) !== null) unchecked.push(ruleId);
  }
  return unchecked;
}

/**
 * Why the candidate, planned again against the rules as they are now, must not be applied; null
 * when it may. A candidate that restates no rule rests on new words, which bring back only what was
 * over before they were said: a later rule can take more of its rule's place while it waits. One
 * whose rule is already in
 * force, such as an apply that was cut off before it settled, adds nothing, but may still replace.
 * Later words win here as they do at intake (ADR-0938, decision 5): they can be said while it waits.
 */
export async function restatementStop(input: {
  repositoryRoot: string;
  candidate: Pick<DurableInstructionCandidateInspection, "ruleId" | "restates" | "restatedWords">;
  plan: Pick<
    DurableInstructionPlan,
    "targetPath" | "replacedPaths" | "heldReplacementPaths" | "operations"
  >;
  store: StoreInstructionPlanning | null;
}): Promise<StoppedRestatement | null> {
  const { repositoryRoot, candidate, plan, store } = input;
  const { restates } = candidate;
  if (plan.targetPath === null) return null;
  const words = await wordsOf(repositoryRoot, candidate);
  if (restates === undefined) {
    if (await ruleOverSince(repositoryRoot, store, plan.targetPath, words.saidAt))
      return { reasonId: RESTATES_INACTIVE_RULE, laterRules: [] };
    return (await sentencesOverSince(repositoryRoot, store, plan.targetPath, words.saidAt))
      ? { reasonId: SENTENCES_OVER_SINCE, laterRules: [] }
      : null;
  }
  const replaces = [...plan.replacedPaths, ...plan.heldReplacementPaths];
  const later = await rulesSaidLater(repositoryRoot, replaces, words.saidAt);
  if (later.length > 0)
    return {
      reasonId: "later_owner_words_kept",
      laterRules: await laterRulesById(repositoryRoot, later, "would_be_replaced"),
    };
  if (plan.operations[0]?.action !== "create") return null;
  if (!plan.replacedPaths.includes(restates))
    return { reasonId: "restated_rule_not_in_force", laterRules: [] };
  if (await ruleOutOfForce(repositoryRoot, store, plan.targetPath))
    return { reasonId: RESTATES_INACTIVE_RULE, laterRules: [] };
  const readRule = store?.readRule ?? generatedRuleReader(repositoryRoot);
  const unchecked = await laterRulesUnchecked(repositoryRoot, words, plan.targetPath, readRule);
  return unchecked.length === 0
    ? null
    : {
        reasonId: "later_owner_words_unchecked",
        laterRules: await laterRulesById(repositoryRoot, unchecked, "not_compared"),
      };
}

/** Whether another candidate still waits to bring the same rule in force from the same source. */
async function sharedSource(
  repositoryRoot: string,
  candidate: DurableInstructionCandidateInspection,
): Promise<boolean> {
  const waiting = await listDurableInstructionCandidates(repositoryRoot);
  return waiting.some(
    (other) => other.ruleId === candidate.ruleId && other.candidateId !== candidate.candidateId,
  );
}

/**
 * Takes a stopped candidate out of the queue without a rule, and says so after the fact. The rule
 * it restates, when still in force, keeps its text and is marked, so its divergence is no longer
 * shown as the resident's to restate.
 */
export async function settleStoppedRestatement(input: {
  repositoryRoot: string;
  candidate: DurableInstructionCandidateInspection;
  planId: string;
  stop: StoppedRestatement;
  store: StoreInstructionPlanning | null;
  now: Date;
}): Promise<AppliedDurableInstruction> {
  const { repositoryRoot, candidate, now } = input;
  const { reasonId: stop, laterRules } = input.stop;
  const laterRuleIds = laterRules.map(({ ruleId }) => ruleId);
  const restated = generatedRuleIdOf(candidate.restates ?? "");
  if (restated !== undefined)
    await markRestatementHeld(
      repositoryRoot,
      { restates: restated },
      { outcome: "not_applied", reasonId: stop },
    );
  // A dormant rule may come back with its own source, so only a rule that cannot loses it.
  const readRule = input.store?.readRule ?? generatedRuleReader(repositoryRoot);
  const keepSource =
    (await readRule(candidate.targetPath)) !== null ||
    (await sharedSource(repositoryRoot, candidate));
  await resolveUnappliedCandidate({ repositoryRoot, candidate, keepSource });
  // A lost notice loses only the after-the-fact line; the candidate is settled either way.
  await recordEffectNotice(repositoryRoot, {
    noticeId: `owner_rule_restatement_not_applied:${candidate.candidateId}:${now.toISOString()}`,
    occurredAt: now.toISOString(),
    effect: "owner_rule_restatement_not_applied",
    targets: [
      candidate.candidateId,
      candidate.ruleId,
      ...(restated === undefined ? [] : [restated]),
      ...laterRuleIds.filter((ruleId) => ruleId !== restated),
    ],
    reason: stoppedReason(stop, candidate.ruleId, laterRuleIds),
    crossCheck: { reviewers: ["the owner rules in force at the apply"], verdict: "agreed" },
    undo: STOP_REMEDIES[stop],
  }).catch(() => undefined);
  return {
    schemaVersion: 1,
    status: "not_applied",
    reasonId: stop,
    ...(laterRules.length === 0 ? {} : { laterRules }),
    candidateId: candidate.candidateId,
    planId: input.planId,
    ruleId: candidate.ruleId,
    targetPath: candidate.targetPath,
    replacedPaths: [],
    heldReplacementPaths: [],
    appliedAt: now.toISOString(),
    commitHash: null,
  };
}

/** The file route's whole answer: the settled candidate when it must not be applied, else null. */
export async function settleIfStopped(input: {
  repositoryRoot: string;
  candidate: DurableInstructionCandidateInspection;
  plan: DurableInstructionPlan;
  now: Date;
}): Promise<AppliedDurableInstruction | null> {
  const { repositoryRoot, candidate, plan, now } = input;
  const stop = await restatementStop({ repositoryRoot, candidate, plan, store: null });
  if (stop === null) return null;
  const { planId } = plan;
  return settleStoppedRestatement({ repositoryRoot, candidate, planId, stop, store: null, now });
}

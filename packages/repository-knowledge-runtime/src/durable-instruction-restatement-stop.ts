// ADR-0938: when a rule stated again from words the owner said earlier must not come in force. The
// words are not new, so they may only take the place of the rule they came from: they never add a
// rule beside others, and never bring back one that was ended. A candidate can wait while the rules
// change, so intake and capture ask this when they plan, and every apply asks it again.
import { promisify } from "node:util";

import { execFile } from "@lervo/bounded-process";
import { recordEffectNotice } from "@lervo/project";
import {
  generatedRuleReader,
  listDurableInstructionCandidates,
  type DurableInstructionCandidateInspection,
  type DurableInstructionPlan,
} from "@lervo/repository-knowledge";

import { repositoryCommittable } from "./checkout-base-branch.js";
import {
  resolveUnappliedCandidate,
  type AppliedDurableInstruction,
} from "./durable-instruction-resolution.js";
import { markRestatementHeld } from "./instruction-capture-restatement.js";
import { generatedRuleIdOf, type StoreInstructionPlanning } from "./instruction-store-planning.js";

const execute = promisify(execFile);
const HISTORY_TIMEOUT_MS = 60_000;

/** Why a waiting restatement is settled without coming in force. */
export type RestatementStop =
  /** The rule it restates was retired, superseded, or restated by another candidate meanwhile. */
  | "restated_rule_not_in_force"
  /** The words gave a rule that is out of force, which only new words of the owner's bring back. */
  | "restates_inactive_rule";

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
 * Why the candidate, planned again against the rules as they are now, must not be applied; null
 * when it may. A candidate that restates no rule rests on new words. One whose rule is already in
 * force, such as an apply that was cut off before it settled, adds nothing.
 */
export async function restatementStop(input: {
  repositoryRoot: string;
  restates: string | undefined;
  plan: Pick<DurableInstructionPlan, "targetPath" | "replacedPaths" | "operations">;
  store: StoreInstructionPlanning | null;
}): Promise<RestatementStop | null> {
  const { plan, restates } = input;
  if (restates === undefined || plan.targetPath === null) return null;
  if (plan.operations[0]?.action !== "create") return null;
  if (!plan.replacedPaths.includes(restates)) return "restated_rule_not_in_force";
  return (await ruleOutOfForce(input.repositoryRoot, input.store, plan.targetPath))
    ? "restates_inactive_rule"
    : null;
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
  stop: RestatementStop;
  store: StoreInstructionPlanning | null;
  now: Date;
}): Promise<AppliedDurableInstruction> {
  const { repositoryRoot, candidate, stop, now } = input;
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
    ],
    reason: `${stop}: rule ${candidate.ruleId}, stated again from earlier words, was not put in force because ${
      stop === "restated_rule_not_in_force"
        ? `the rule it was to replace, ${restated}, is no longer in force`
        : "that rule was ended before"
    }`,
    crossCheck: { reviewers: ["the owner rules in force at the apply"], verdict: "agreed" },
    undo: "state the rule again from new words of the owner's: lervo knowledge instruction intake",
  }).catch(() => undefined);
  return {
    schemaVersion: 1,
    status: "not_applied",
    reasonId: stop,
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
  const { restates } = candidate;
  const stop = await restatementStop({ repositoryRoot, restates, plan, store: null });
  if (stop === null) return null;
  const { planId } = plan;
  return settleStoppedRestatement({ repositoryRoot, candidate, planId, stop, store: null, now });
}

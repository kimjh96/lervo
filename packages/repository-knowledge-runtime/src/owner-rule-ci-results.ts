// ADR-0743, the `ci` point: what the workflow jobs a rule's `ci` point names did on a UTC day. The
// resident reads the day's runs through `gh` outside its cycle (ADR-0959); the cycle that writes the
// day's report records from those runs each job that finished that day as the rule's `ci` result:
// `kept` for success, `violated` for failure. A job that was skipped, cancelled, or is still running
// says nothing of the rule. Runs that could not be read leave the day's `ci` counts unread, never
// zero, and so does a named job the repository's workflows no longer run.
import type { KnowledgeRuleCiCheck, KnowledgeRuleProfile } from "@lervo/repository-knowledge";

import type { OwnerRuleCiJob } from "./owner-rule-ci-forge.js";
import { readCiReadingState, readStoredCiRuns, type StoredCiRun } from "./owner-rule-ci-runs.js";
import { ownerRuleCiUnread } from "./owner-rule-ci-unread.js";
import {
  readOwnerRulePointResults,
  recordOwnerRulePointResult,
  type OwnerRulePointResult,
} from "./owner-rule-point-results.js";

/**
 * How the day's CI jobs were read: how many results they gave and which named jobs the
 * repository's workflows no longer run, so none of theirs was read, or why none could be read.
 */
export type OwnerRuleCiRead =
  | { status: "read"; results: number; unresolved: string[] }
  | { status: "unreadable"; reason: string };

const DAY_MS = 24 * 60 * 60 * 1000;
const READING_WAIT_MS = 23 * 60 * 60 * 1000;
const JOB_REFERENCE = /(\.github\/workflows\/[^\s#;()]+\.ya?ml)#([A-Za-z0-9_-]+)/gu;

/**
 * When the report of `day` stops waiting for a reading that has not ended. The next day's report
 * takes its place an hour later, so the last chance to write it is taken with the `ci` counts
 * unknown. A reading that fails from then on gives up, which wakes the cycle that writes it.
 */
export const ownerRuleCiReadingEndsAt = (day: string): number =>
  Date.parse(`${day}T00:00:00.000Z`) + DAY_MS + READING_WAIT_MS;

/** The `<workflow path>#<job id>` references a `ci` check text names, in order, once each. */
export function ownerRuleCiJobReferences(check: string): string[] {
  return [...new Set([...check.matchAll(JOB_REFERENCE)].map((match) => `${match[1]}#${match[2]}`))];
}

/** Whether the forge's job name is the job's: its name, or a matrix instance of it. */
const sameJob = (forgeName: string, name: string) =>
  forgeName === name || forgeName.startsWith(`${name} (`);

type CiRule = Pick<KnowledgeRuleProfile, "ruleId" | "enforcement">;

/**
 * Each named workflow's jobs to read, with the rule and check text each result belongs to, and the
 * named jobs the repository's workflows no longer run: a job renamed or removed since the point was
 * placed gives no result, and its point must not read as one that saw none.
 */
function targetsOf(rules: readonly CiRule[], ciChecks: readonly KnowledgeRuleCiCheck[]) {
  const names = new Map(ciChecks.map((ci) => [ci.check, ci.name ?? ci.check.split("#")[1]!]));
  const targets = new Map<string, { ruleId: string; check: string; name: string }[]>();
  const unresolved = new Set<string>();
  for (const rule of rules)
    for (const { point, check } of rule.enforcement?.points ?? []) {
      if (point !== "ci") continue;
      for (const reference of ownerRuleCiJobReferences(check)) {
        const name = names.get(reference);
        if (name === undefined) {
          unresolved.add(reference);
          continue;
        }
        const workflow = reference.split("#")[0]!;
        targets.set(workflow, [
          ...(targets.get(workflow) ?? []),
          { ruleId: rule.ruleId, check, name },
        ]);
      }
    }
  return { targets, unresolved: [...unresolved].sort() };
}

/** The workflows whose runs the rules' `ci` points need, by path, in order. */
export function ownerRuleCiWorkflows(
  rules: readonly CiRule[],
  ciChecks: readonly KnowledgeRuleCiCheck[],
): string[] {
  return [...targetsOf(rules, ciChecks).targets.keys()].sort();
}

export const namesOwnerRuleCiPoint = (rules: readonly CiRule[]): boolean =>
  rules.some((rule) => rule.enforcement?.points.some((point) => point.point === "ci"));

/** The days a job that finished on `day` may belong to a run of: the day before, and the day. */
export function ownerRuleCiRunDays(day: string): [string, string] {
  const previous = new Date(Date.parse(`${day}T00:00:00.000Z`) - DAY_MS).toISOString();
  return [previous.slice(0, 10), day];
}

/** The results one job gives the rules whose `ci` point names it, when it finished on `day`. */
function resultsOf(
  runId: number,
  job: OwnerRuleCiJob,
  targets: readonly { ruleId: string; check: string; name: string }[],
  day: string,
): OwnerRulePointResult[] {
  const outcome =
    job.conclusion === "success" ? "kept" : job.conclusion === "failure" ? "violated" : null;
  if (outcome === null || job.completedAt === null || job.completedAt.slice(0, 10) !== day)
    return [];
  return targets
    .filter((target) => sameJob(job.name, target.name))
    .map((target) => ({
      at: new Date(job.completedAt!).toISOString(),
      ruleId: target.ruleId,
      point: "ci",
      outcome,
      check: target.check,
      provider: "",
      sessionDigest: "",
      agentId: null,
      subject: `ci:${runId}/${job.id}`,
    }));
}

/** Every stored run of `workflows` the day's report needs, or null when one listed is missing. */
async function storedRuns(
  root: string,
  day: string,
  workflows: ReadonlySet<string>,
  listed: { workflows: readonly string[]; runs: number },
): Promise<StoredCiRun[] | null> {
  const days = await Promise.all(
    ownerRuleCiRunDays(day).map((each) => readStoredCiRuns(root, each)),
  );
  const runs = days.flatMap((each) => [...each.values()]);
  const read = runs.filter((run) => listed.workflows.includes(run.workflow));
  return read.length < listed.runs ? null : runs.filter((run) => workflows.has(run.workflow));
}

/**
 * Records each result of the day's jobs not recorded yet, from the runs the resident read. `rules`
 * are the rules in force; `ciChecks` the jobs the repository's workflows run, which give each named
 * job its name on the forge. It asks no forge: a reading that has not ended is `waiting`, and
 * nothing is recorded in part.
 */
export async function recordOwnerRuleCiResults(input: {
  root: string;
  day: string;
  now: Date;
  rules: readonly CiRule[];
  ciChecks: () => Promise<readonly KnowledgeRuleCiCheck[]>;
  record?: (root: string, entry: OwnerRulePointResult) => Promise<void>;
}): Promise<OwnerRuleCiRead | { status: "waiting" }> {
  const { root, day } = input;
  const record = input.record ?? recordOwnerRulePointResult;
  if (!namesOwnerRuleCiPoint(input.rules)) return { status: "read", results: 0, unresolved: [] };
  const ciChecks = await input.ciChecks().catch(() => null);
  if (ciChecks === null) return ownerRuleCiUnread("ci_workflows_unreadable");
  const already = await readOwnerRulePointResults(root, day);
  if (already === "unreadable") return ownerRuleCiUnread("point_results_unreadable");
  const { targets, unresolved } = targetsOf(input.rules, ciChecks);
  if (targets.size === 0) return { status: "read", results: 0, unresolved };

  const { settled } = readCiReadingState(root);
  const reading = settled?.day === day ? settled : null;
  if (reading?.status === "unread") return ownerRuleCiUnread(reading.code);
  // A rule that named a workflow since the reading ended has the day read again for it.
  if (reading === null || [...targets.keys()].some((each) => !reading.workflows.includes(each)))
    return input.now.getTime() < ownerRuleCiReadingEndsAt(day)
      ? { status: "waiting" }
      : ownerRuleCiUnread("ci_read_unfinished");
  const runs = await storedRuns(root, day, new Set(targets.keys()), reading).catch(() => null);
  if (runs === null) return ownerRuleCiUnread("ci_runs_unkept");

  const seen = new Set(
    already.results.map((each) => JSON.stringify([each.ruleId, each.subject, each.outcome])),
  );
  let results = 0;
  for (const run of runs)
    for (const job of run.jobs)
      for (const entry of resultsOf(run.runId, job, targets.get(run.workflow)!, day)) {
        const key = JSON.stringify([entry.ruleId, entry.subject, entry.outcome]);
        if (seen.has(key)) continue;
        seen.add(key);
        const recorded = await record(root, entry).then(
          () => true,
          () => false,
        );
        if (!recorded) return ownerRuleCiUnread("point_results_unrecorded");
        results += 1;
      }
  return { status: "read", results, unresolved };
}

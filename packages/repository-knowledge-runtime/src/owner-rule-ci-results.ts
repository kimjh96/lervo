// ADR-0743, the `ci` point: what the workflow jobs a rule's `ci` point names did on a UTC day. Before
// the resident writes the day's report, it reads through `gh` the runs of each named workflow and
// their jobs, and records each job that finished that day as the rule's `ci` result: `kept` for
// success, `violated` for failure. A job that was skipped, cancelled, or is still running says
// nothing of the rule. GitHub that cannot be read leaves the day's `ci` counts unread, never zero,
// and so does a named job the repository's workflows no longer run.
import type { KnowledgeRuleCiCheck, KnowledgeRuleProfile } from "@lervo/repository-knowledge";

import { ghRunner, type Runner } from "./github-cli-runner.js";
import {
  readOwnerRulePointResults,
  recordOwnerRulePointResult,
  type OwnerRulePointResult,
} from "./owner-rule-point-results.js";

/** One job of a workflow run, as the forge reports it. */
export interface OwnerRuleCiJob {
  id: number;
  name: string;
  conclusion: string | null;
  completedAt: string | null;
}

/** The forge reads, replaceable in tests. */
export interface OwnerRuleCiForge {
  /** The IDs of the runs of the workflow file created in the range `<from>..<to>`. */
  runs(workflowFile: string, created: string): Promise<number[]>;
  /** Every job of the run, of every attempt. */
  jobs(runId: number): Promise<OwnerRuleCiJob[]>;
}

/**
 * How the day's CI jobs were read: how many results they gave and which named jobs the
 * repository's workflows no longer run, so none of theirs was read, or why none could be read.
 */
export type OwnerRuleCiRead =
  | { status: "read"; results: number; unresolved: string[] }
  | { status: "unreadable"; reason: string };

/** More runs than this in a day are not read in part; the day's `ci` counts stay unread. */
const MAXIMUM_RUNS = 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const JOB_REFERENCE = /(\.github\/workflows\/[^\s#;()]+\.ya?ml)#([A-Za-z0-9_-]+)/gu;

/** The `<workflow path>#<job id>` references a `ci` check text names, in order, once each. */
export function ownerRuleCiJobReferences(check: string): string[] {
  return [...new Set([...check.matchAll(JOB_REFERENCE)].map((match) => `${match[1]}#${match[2]}`))];
}

/** Whether the forge's job name is the job's: its name, or a matrix instance of it. */
const sameJob = (forgeName: string, name: string) =>
  forgeName === name || forgeName.startsWith(`${name} (`);

/** The `gh` adapter: the repository is the one `gh` resolves from the checkout. */
export function ghOwnerRuleCiForge(
  root: string,
  run: Runner = ghRunner(root, "gh"),
): OwnerRuleCiForge {
  const lines = (text: string) => text.split("\n").filter((line) => line !== "");
  return {
    runs: async (workflowFile, created) =>
      lines(
        await run([
          "api",
          `repos/{owner}/{repo}/actions/workflows/${encodeURIComponent(workflowFile)}/runs?created=${created}&per_page=100`,
          "--paginate",
          "--jq",
          ".workflow_runs[].id",
        ]),
      ).map(Number),
    jobs: async (runId) =>
      lines(
        await run([
          "api",
          `repos/{owner}/{repo}/actions/runs/${runId}/jobs?filter=all&per_page=100`,
          "--paginate",
          "--jq",
          ".jobs[] | {id, name, conclusion, completedAt: .completed_at}",
        ]),
      ).map((line) => JSON.parse(line) as OwnerRuleCiJob),
  };
}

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

/**
 * Reads the day's jobs of the workflows the rules' `ci` points name and records each result not
 * recorded yet. `rules` are the rules in force; `ciChecks` the jobs the repository's workflows run,
 * which give each named job its name on the forge.
 */
export async function recordOwnerRuleCiResults(input: {
  root: string;
  day: string;
  rules: readonly CiRule[];
  ciChecks: () => Promise<readonly KnowledgeRuleCiCheck[]>;
  forge: OwnerRuleCiForge;
  record?: (root: string, entry: OwnerRulePointResult) => Promise<void>;
}): Promise<OwnerRuleCiRead> {
  const record = input.record ?? recordOwnerRulePointResult;
  const named = input.rules.some((rule) =>
    rule.enforcement?.points.some((point) => point.point === "ci"),
  );
  if (!named) return { status: "read", results: 0, unresolved: [] };
  const ciChecks = await input.ciChecks().catch(() => null);
  if (ciChecks === null)
    return { status: "unreadable", reason: "the repository's workflows could not be read" };
  const previous = new Date(Date.parse(`${input.day}T00:00:00.000Z`) - DAY_MS)
    .toISOString()
    .slice(0, 10);
  const already = await readOwnerRulePointResults(input.root, input.day);
  if (already === "unreadable")
    return { status: "unreadable", reason: "the day's point results could not be read" };
  const seen = new Set(
    already.results.map((each) => JSON.stringify([each.ruleId, each.subject, each.outcome])),
  );
  const { targets: byWorkflow, unresolved } = targetsOf(input.rules, ciChecks);
  const found: OwnerRulePointResult[] = [];
  try {
    for (const [workflow, targets] of byWorkflow) {
      // A job that finished on the day may belong to a run created the day before.
      const runs = await input.forge.runs(workflow.split("/").at(-1)!, `${previous}..${input.day}`);
      if (runs.length > MAXIMUM_RUNS)
        return { status: "unreadable", reason: `more than ${MAXIMUM_RUNS} runs of ${workflow}` };
      for (const runId of runs)
        for (const job of await input.forge.jobs(runId))
          found.push(...resultsOf(runId, job, targets, input.day));
    }
  } catch {
    // `gh`'s own error can name hosts or credentials, so only that it failed is kept.
    return { status: "unreadable", reason: "GitHub could not be read through gh" };
  }
  let results = 0;
  for (const entry of found) {
    const key = JSON.stringify([entry.ruleId, entry.subject, entry.outcome]);
    if (seen.has(key)) continue;
    seen.add(key);
    const recorded = await record(input.root, entry).then(
      () => true,
      () => false,
    );
    if (!recorded) return { status: "unreadable", reason: "the results could not be recorded" };
    results += 1;
  }
  return { status: "read", results, unresolved };
}

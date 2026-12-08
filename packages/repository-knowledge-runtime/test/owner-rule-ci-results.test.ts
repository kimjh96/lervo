import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import type { KnowledgeRuleEnforcement } from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  ghOwnerRuleCiForge,
  ownerRuleCiJobReferences,
  recordOwnerRuleCiResults,
  type OwnerRuleCiForge,
  type OwnerRuleCiJob,
} from "../src/owner-rule-ci-results.js";
import { ownerRuleDayReportPoints } from "../src/owner-rule-day-report-points.js";
import {
  OWNER_RULE_POINT_RESULTS_DIRECTORY,
  readOwnerRulePointResults,
} from "../src/owner-rule-point-results.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function root(): Promise<string> {
  const made = await mkdtemp(resolve(tmpdir(), "lervo-rule-ci-"));
  roots.push(made);
  return made;
}

const TITLE = ".github/workflows/commit-convention.yml#commitlint (Validate pull request title)";
const BOTH =
  ".github/workflows/commit-convention.yml#commitlint; .github/workflows/quality.yml#lint (lint)";

const profile = (checks: string[]): KnowledgeRuleEnforcement => ({
  basedOn: `sha256:${"a".repeat(64)}`,
  points: checks.map((check) => ({ point: "ci", check })),
  none: null,
  noMechanism: [],
  by: "owner",
  evidenceRefs: [],
  decidedAt: "2026-12-06T00:00:00.000Z",
});

const rules = [
  { ruleId: "rule_titles", enforcement: profile([TITLE]) },
  { ruleId: "rule_both", enforcement: profile([BOTH]) },
];

const ciChecks = async () => [
  { check: ".github/workflows/commit-convention.yml#commitlint", name: "commitlint" },
  // A job with no `name` is named by its ID on the forge.
  { check: ".github/workflows/quality.yml#lint", name: null },
];

const job = (
  id: number,
  name: string,
  conclusion: string | null,
  completedAt: string | null = "2026-12-06T10:00:00Z",
): OwnerRuleCiJob => ({ id, name, conclusion, completedAt });

/** A forge whose runs and jobs are given per workflow file and run. */
function forge(
  runs: Record<string, number[]>,
  jobs: Record<number, OwnerRuleCiJob[]>,
): OwnerRuleCiForge & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    runs: async (file, created) => {
      calls.push(`runs ${file} ${created}`);
      return runs[file] ?? [];
    },
    jobs: async (runId) => {
      calls.push(`jobs ${runId}`);
      return jobs[runId] ?? [];
    },
  };
}

describe("the ci point's results (ADR-0743)", () => {
  it("reads each named job reference of a check text, once each", () => {
    expect(ownerRuleCiJobReferences(TITLE)).toEqual([
      ".github/workflows/commit-convention.yml#commitlint",
    ]);
    expect(ownerRuleCiJobReferences(`${BOTH}; ${BOTH}`)).toEqual([
      ".github/workflows/commit-convention.yml#commitlint",
      ".github/workflows/quality.yml#lint",
    ]);
    expect(ownerRuleCiJobReferences("packages/cli/test/titles.test.ts")).toEqual([]);
  });

  it("records the day's finished jobs of each named workflow as kept or violated", async () => {
    const at = await root();
    const github = forge(
      { "commit-convention.yml": [11, 12], "quality.yml": [21] },
      {
        11: [
          job(1, "commitlint", "success"),
          // A matrix instance is the job's; a job whose name only starts the same is not.
          job(2, "commitlint (ubuntu)", "failure"),
          job(3, "commitlint-extra", "failure"),
          // Skipped, cancelled, and running jobs say nothing of the rule.
          job(4, "commitlint", "skipped"),
          job(5, "commitlint", "cancelled"),
          job(6, "commitlint", null, null),
        ],
        12: [
          // A run created the day before whose job finished on the day counts; others do not.
          job(7, "commitlint", "success", "2026-12-05T23:59:59Z"),
          job(8, "commitlint", "success", "2026-12-07T00:00:00Z"),
        ],
        21: [job(9, "lint", "failure")],
      },
    );
    expect(
      await recordOwnerRuleCiResults({
        root: at,
        day: "2026-12-06",
        rules,
        ciChecks,
        forge: github,
      }),
    ).toEqual({ status: "read", results: 5, unresolved: [] });
    expect(github.calls).toEqual([
      "runs commit-convention.yml 2026-12-05..2026-12-06",
      "jobs 11",
      "jobs 12",
      "runs quality.yml 2026-12-05..2026-12-06",
      "jobs 21",
    ]);
    const read = await readOwnerRulePointResults(at, "2026-12-06");
    if (read === "unreadable") throw new Error("unreadable");
    expect(
      read.results.map((each) => [each.ruleId, each.check, each.outcome, each.subject, each.at]),
    ).toEqual([
      ["rule_titles", TITLE, "kept", "ci:11/1", "2026-12-06T10:00:00.000Z"],
      ["rule_both", BOTH, "kept", "ci:11/1", "2026-12-06T10:00:00.000Z"],
      ["rule_titles", TITLE, "violated", "ci:11/2", "2026-12-06T10:00:00.000Z"],
      ["rule_both", BOTH, "violated", "ci:11/2", "2026-12-06T10:00:00.000Z"],
      ["rule_both", BOTH, "violated", "ci:21/9", "2026-12-06T10:00:00.000Z"],
    ]);
    expect(read.results.every((each) => each.point === "ci" && each.agentId === null)).toBe(true);
    // A later read of the same day records nothing again.
    expect(
      await recordOwnerRuleCiResults({
        root: at,
        day: "2026-12-06",
        rules,
        ciChecks,
        forge: github,
      }),
    ).toEqual({ status: "read", results: 0, unresolved: [] });
  });

  it("reads nothing when no rule in force names a ci point", async () => {
    const github = forge({}, {});
    const checks = vi.fn(ciChecks);
    expect(
      await recordOwnerRuleCiResults({
        root: await root(),
        day: "2026-12-06",
        rules: [{ ruleId: "rule_words", enforcement: null }],
        ciChecks: checks,
        forge: github,
      }),
    ).toEqual({ status: "read", results: 0, unresolved: [] });
    expect(checks).not.toHaveBeenCalled();
    expect(github.calls).toEqual([]);
  });

  it("names, without reading it, each job the repository's workflows no longer run", async () => {
    const github = forge({}, {});
    expect(
      await recordOwnerRuleCiResults({
        root: await root(),
        day: "2026-12-06",
        rules,
        ciChecks: async () => [],
        forge: github,
      }),
    ).toEqual({
      status: "read",
      results: 0,
      unresolved: [
        ".github/workflows/commit-convention.yml#commitlint",
        ".github/workflows/quality.yml#lint",
      ],
    });
    expect(github.calls).toEqual([]);
  });

  it("shows a ci point whose job was renamed as unread, never as a day with no result (Bora, #1521)", async () => {
    const tests = ".github/workflows/ci.yml#tests";
    const renamed = [{ ruleId: "rule_tests", enforcement: profile([tests]) }];
    const ci = await recordOwnerRuleCiResults({
      root: await root(),
      day: "2026-12-06",
      rules: renamed,
      ciChecks: async () => [],
      forge: forge({}, {}),
    });
    expect(
      ownerRuleDayReportPoints("rule_tests", renamed[0]!.enforcement, { results: [], ci }),
    ).toEqual([
      {
        point: "ci",
        check: tests,
        counted: false,
        kept: null,
        violated: null,
        note: `CI jobs not read: the repository's workflows no longer run ${tests}`,
      },
    ]);
  });

  it("reads the jobs still run and leaves unread a point one of whose jobs is gone", async () => {
    const at = await root();
    const github = forge(
      { "commit-convention.yml": [11] },
      { 11: [job(1, "commitlint", "success")] },
    );
    const only = async () => [
      { check: ".github/workflows/commit-convention.yml#commitlint", name: "commitlint" },
    ];
    const ci = await recordOwnerRuleCiResults({
      root: at,
      day: "2026-12-06",
      rules,
      ciChecks: only,
      forge: github,
    });
    expect(ci).toEqual({
      status: "read",
      results: 2,
      unresolved: [".github/workflows/quality.yml#lint"],
    });
    const read = await readOwnerRulePointResults(at, "2026-12-06");
    if (read === "unreadable") throw new Error("unreadable");
    // The title rule names only the job still run, so it counts; the other names a gone job too.
    expect(
      ownerRuleDayReportPoints("rule_titles", rules[0]!.enforcement, { results: read.results, ci }),
    ).toMatchObject([{ kept: 1, violated: 0, note: null }]);
    expect(
      ownerRuleDayReportPoints("rule_both", rules[1]!.enforcement, { results: read.results, ci }),
    ).toMatchObject([
      {
        kept: null,
        violated: null,
        note: "CI jobs not read: the repository's workflows no longer run .github/workflows/quality.yml#lint",
      },
    ]);
  });

  it("leaves the day's ci counts unread, never zero, when anything cannot be read or written", async () => {
    const at = await root();
    const day = "2026-12-06";
    const failing = (): OwnerRuleCiForge => ({
      runs: async () => {
        throw new Error("gh: HTTP 401 for token ghp_secret");
      },
      jobs: async () => [],
    });
    expect(
      await recordOwnerRuleCiResults({
        root: at,
        day,
        rules,
        ciChecks: async () => {
          throw new Error("git failed");
        },
        forge: forge({}, {}),
      }),
    ).toEqual({ status: "unreadable", reason: "the repository's workflows could not be read" });
    // gh's own words can name a credential, so only that it failed is kept.
    expect(
      await recordOwnerRuleCiResults({ root: at, day, rules, ciChecks, forge: failing() }),
    ).toEqual({ status: "unreadable", reason: "GitHub could not be read through gh" });
    const many = forge(
      { "commit-convention.yml": Array.from({ length: 1001 }, (_, index) => index) },
      {},
    );
    expect(await recordOwnerRuleCiResults({ root: at, day, rules, ciChecks, forge: many })).toEqual(
      {
        status: "unreadable",
        reason: "more than 1000 runs of .github/workflows/commit-convention.yml",
      },
    );
    expect(many.calls).not.toContain("jobs 0");
    const one = forge({ "commit-convention.yml": [11] }, { 11: [job(1, "commitlint", "success")] });
    expect(
      await recordOwnerRuleCiResults({
        root: at,
        day,
        rules,
        ciChecks,
        forge: one,
        record: async () => {
          throw new Error("disk full");
        },
      }),
    ).toEqual({ status: "unreadable", reason: "the results could not be recorded" });
    expect(await readOwnerRulePointResults(at, day)).toEqual({ results: [], skipped: 0 });
  });

  it("reads no forge when the day's recorded results cannot be read", async () => {
    const at = await root();
    // A day's file that is not a file cannot be read whole.
    await mkdir(resolve(at, OWNER_RULE_POINT_RESULTS_DIRECTORY, "2026-12-06.jsonl"), {
      recursive: true,
    });
    const github = forge({}, {});
    expect(
      await recordOwnerRuleCiResults({
        root: at,
        day: "2026-12-06",
        rules,
        ciChecks,
        forge: github,
      }),
    ).toEqual({ status: "unreadable", reason: "the day's point results could not be read" });
    expect(github.calls).toEqual([]);
  });

  it("asks gh for the workflow's runs and every attempt's jobs, through every page", async () => {
    const run = vi.fn(async (args: string[]) =>
      args[1]!.includes("/jobs")
        ? `${JSON.stringify({ id: 1, name: "commitlint", conclusion: "success", completedAt: "2026-12-06T10:00:00Z" })}\n`
        : "11\n12\n",
    );
    const github = ghOwnerRuleCiForge("/repo", run);
    expect(await github.runs("commit-convention.yml", "2026-12-05..2026-12-06")).toEqual([11, 12]);
    expect(await github.jobs(11)).toEqual([
      { id: 1, name: "commitlint", conclusion: "success", completedAt: "2026-12-06T10:00:00Z" },
    ]);
    expect(run.mock.calls.map(([args]) => args)).toEqual([
      [
        "api",
        "repos/{owner}/{repo}/actions/workflows/commit-convention.yml/runs?created=2026-12-05..2026-12-06&per_page=100",
        "--paginate",
        "--jq",
        ".workflow_runs[].id",
      ],
      [
        "api",
        "repos/{owner}/{repo}/actions/runs/11/jobs?filter=all&per_page=100",
        "--paginate",
        "--jq",
        ".jobs[] | {id, name, conclusion, completedAt: .completed_at}",
      ],
    ]);
  });
});

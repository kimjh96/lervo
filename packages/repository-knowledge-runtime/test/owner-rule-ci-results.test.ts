import { appendFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import type { KnowledgeRuleEnforcement } from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { OwnerRuleCiJob } from "../src/owner-rule-ci-forge.js";
import {
  ownerRuleCiJobReferences,
  recordOwnerRuleCiResults,
} from "../src/owner-rule-ci-results.js";
import {
  OWNER_RULE_CI_RUNS_DIRECTORY,
  storeCiRun,
  writeCiReadingState,
} from "../src/owner-rule-ci-runs.js";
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

const DAY = "2026-12-06";
const NOW = new Date("2026-12-07T03:00:00.000Z");
const COMMITS = ".github/workflows/commit-convention.yml";
const QUALITY = ".github/workflows/quality.yml";

/** The runs the resident stored for the day, under a reading that ended. */
async function stored(
  at: string,
  runs: readonly [workflow: string, runId: number, jobs: OwnerRuleCiJob[], created?: string][],
  workflows = [COMMITS, QUALITY],
): Promise<void> {
  for (const [workflow, runId, jobs, created = DAY] of runs)
    await storeCiRun(at, created, { workflow, runId, attempt: 1, completed: true, jobs });
  await writeCiReadingState(at, {
    settled: { day: DAY, status: "read", workflows, runs: runs.length },
    failing: null,
  });
}

const recorded = (
  at: string,
  extra: Partial<Parameters<typeof recordOwnerRuleCiResults>[0]> = {},
) => recordOwnerRuleCiResults({ root: at, day: DAY, now: NOW, rules, ciChecks, ...extra });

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
    await stored(
      at,
      [
        [
          COMMITS,
          11,
          [
            job(1, "commitlint", "success"),
            // A matrix instance is the job's; a job whose name only starts the same is not.
            job(2, "commitlint (ubuntu)", "failure"),
            job(3, "commitlint-extra", "failure"),
          ],
        ],
        [
          COMMITS,
          12,
          [
            job(7, "commitlint", "success", "2026-12-05T23:59:59Z"),
            job(8, "commitlint", "success", "2026-12-07T00:00:00Z"),
          ],
        ],
        // A run created the day before whose job finished on the day counts.
        [QUALITY, 21, [job(9, "lint", "failure")], "2026-12-05"],
        // A stored workflow no rule names any more gives nothing.
        [".github/workflows/ade.yml", 31, [job(10, "lint", "failure")]],
      ],
      [COMMITS, QUALITY, ".github/workflows/ade.yml"],
    );
    expect(await recorded(at)).toEqual({ status: "read", results: 5, unresolved: [] });
    const read = await readOwnerRulePointResults(at, DAY);
    if (read === "unreadable") throw new Error("unreadable");
    expect(
      read.results
        .map((each) => [each.ruleId, each.check, each.outcome, each.subject, each.at])
        .sort(),
    ).toEqual(
      [
        ["rule_titles", TITLE, "kept", "ci:11/1", "2026-12-06T10:00:00.000Z"],
        ["rule_both", BOTH, "kept", "ci:11/1", "2026-12-06T10:00:00.000Z"],
        ["rule_titles", TITLE, "violated", "ci:11/2", "2026-12-06T10:00:00.000Z"],
        ["rule_both", BOTH, "violated", "ci:11/2", "2026-12-06T10:00:00.000Z"],
        ["rule_both", BOTH, "violated", "ci:21/9", "2026-12-06T10:00:00.000Z"],
      ].sort(),
    );
    expect(read.results.every((each) => each.point === "ci" && each.agentId === null)).toBe(true);
    // A later cycle over the same day records nothing again.
    expect(await recorded(at)).toEqual({ status: "read", results: 0, unresolved: [] });
  });

  it("waits for a reading that has not ended, and says so once its time is over", async () => {
    const at = await root();
    expect(await recorded(at)).toEqual({ status: "waiting" });
    // Another day's reading, and one that read fewer workflows than are named now, are not the day's.
    await writeCiReadingState(at, {
      settled: { day: "2026-12-05", status: "read", workflows: [COMMITS, QUALITY], runs: 0 },
      failing: null,
    });
    expect(await recorded(at)).toEqual({ status: "waiting" });
    await stored(at, [], [COMMITS]);
    expect(await recorded(at)).toEqual({ status: "waiting" });
    expect(await recorded(at, { now: new Date("2026-12-07T22:59:59.999Z") })).toEqual({
      status: "waiting",
    });
    expect(await recorded(at, { now: new Date("2026-12-07T23:00:00.000Z") })).toEqual({
      status: "unreadable",
      reason:
        "ci_read_unfinished: the day's jobs were still being read when its report had to be written",
    });
    expect(await readOwnerRulePointResults(at, DAY)).toEqual({ results: [], skipped: 0 });
  });

  it("reads nothing when no rule in force names a ci point", async () => {
    const checks = vi.fn(ciChecks);
    expect(
      await recorded(await root(), {
        rules: [{ ruleId: "rule_words", enforcement: null }],
        ciChecks: checks,
      }),
    ).toEqual({ status: "read", results: 0, unresolved: [] });
    expect(checks).not.toHaveBeenCalled();
  });

  it("names, without waiting for it, each job the repository's workflows no longer run", async () => {
    expect(await recorded(await root(), { ciChecks: async () => [] })).toEqual({
      status: "read",
      results: 0,
      unresolved: [`${COMMITS}#commitlint`, `${QUALITY}#lint`],
    });
  });

  it("shows a ci point whose job was renamed as unread, never as a day with no result (Bora, #1521)", async () => {
    const tests = ".github/workflows/ci.yml#tests";
    const renamed = [{ ruleId: "rule_tests", enforcement: profile([tests]) }];
    const ci = await recorded(await root(), { rules: renamed, ciChecks: async () => [] });
    if (ci.status === "waiting") throw new Error("waiting");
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
    await stored(at, [[COMMITS, 11, [job(1, "commitlint", "success")]]], [COMMITS]);
    const ci = await recorded(at, {
      ciChecks: async () => [{ check: `${COMMITS}#commitlint`, name: "commitlint" }],
    });
    if (ci.status === "waiting") throw new Error("waiting");
    expect(ci).toEqual({ status: "read", results: 2, unresolved: [`${QUALITY}#lint`] });
    const read = await readOwnerRulePointResults(at, DAY);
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

  it("leaves the day's ci counts unread with a code, never zero, when anything is missing", async () => {
    const at = await root();
    const unread = (code: string) => ({
      status: "unreadable",
      reason: expect.stringMatching(new RegExp(`^${code}: .+`, "u")) as string,
    });
    expect(
      await recorded(at, {
        ciChecks: async () => {
          throw new Error("git failed");
        },
      }),
    ).toEqual(unread("ci_workflows_unreadable"));
    // The reading gave up: its own code stands.
    await writeCiReadingState(at, {
      settled: { day: DAY, status: "unread", workflows: [], code: "forge_incomplete" },
      failing: null,
    });
    expect(await recorded(at)).toEqual(unread("forge_incomplete"));
    // The reading counted two runs and one is gone, or its line was cut.
    await stored(at, [
      [COMMITS, 11, [job(1, "commitlint", "success")]],
      [COMMITS, 12, []],
    ]);
    await rm(resolve(at, OWNER_RULE_CI_RUNS_DIRECTORY, `${DAY}.jsonl`));
    expect(await recorded(at)).toEqual(unread("ci_runs_unkept"));
    await stored(at, [[COMMITS, 11, [job(1, "commitlint", "success")]]]);
    await appendFile(resolve(at, OWNER_RULE_CI_RUNS_DIRECTORY, `${DAY}.jsonl`), '{"workflow":');
    expect(
      await recorded(at, {
        record: async () => {
          throw new Error("disk full");
        },
      }),
    ).toEqual(unread("point_results_unrecorded"));
    expect(await readOwnerRulePointResults(at, DAY)).toEqual({ results: [], skipped: 0 });
  });

  it("records nothing when the day's recorded results cannot be read", async () => {
    const at = await root();
    await stored(at, [[COMMITS, 11, [job(1, "commitlint", "success")]]]);
    // A day's file that is not a file cannot be read whole.
    await mkdir(resolve(at, OWNER_RULE_POINT_RESULTS_DIRECTORY, `${DAY}.jsonl`), {
      recursive: true,
    });
    const record = vi.fn(async () => undefined);
    expect(await recorded(at, { record })).toMatchObject({
      reason: expect.stringMatching(/^point_results_unreadable: /u) as string,
    });
    expect(record).not.toHaveBeenCalled();
  });
});

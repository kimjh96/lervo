import { spawnSync } from "node:child_process";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";
import { parse } from "yaml";

import {
  blockedPreparationNotice,
  coversEveryTestShard,
  evaluateReleaseCi,
  supersededStep,
} from "../lib/ci-release-admission.mjs";
import {
  mainContains,
  observeReleaseCi,
  pullRequestPinned,
} from "../lib/ci-release-observation.mjs";
import { renderReleasePrBody } from "../lib/release-pr-body.mjs";

// The workflow's own test matrix, so the admission's shard rule follows the jobs Code quality runs.
const codeQuality = parse(
  await readFile(
    resolve(import.meta.dirname, "../../../.github/workflows/code-quality.yml"),
    "utf8",
  ),
);
const shardNames = (count) =>
  Array.from({ length: count }, (_, index) => `Tests (shard ${index + 1}/${count})`);
const workflowShards = codeQuality.jobs.test.strategy.matrix.shard.map((shard) =>
  codeQuality.jobs.test.name.replace("${{ matrix.shard }}", String(shard)),
);
const revision = "a".repeat(40);
const repository = "owner/repository";
const run = {
  id: 7,
  head_sha: revision,
  head_branch: "main",
  head_repository: { full_name: repository },
  workflow_id: 3,
  event: "push",
  status: "completed",
  conclusion: "success",
};
const jobs = [
  "ESLint and Prettier",
  "CI verification (lervo-ci-v1)",
  "Release manifest and SBOM",
  "Distribution smoke checks",
  ...workflowShards,
].map((name) => ({
  name,
  conclusion: "success",
  ...(name === "Release manifest and SBOM"
    ? { steps: [{ name: "Release metadata mode: exact", conclusion: "success" }] }
    : {}),
}));
const input = { repository, revision, workflowId: 3, run, jobs, requireFull: true };

describe("release effect CI admission", () => {
  it("requires exact repository, revision, branch, workflow, event and successful completion", () => {
    expect(evaluateReleaseCi(input).status).toBe("ready");
    for (const mismatch of [
      { head_sha: "b".repeat(40) },
      { head_branch: "feature" },
      { head_repository: { full_name: "fork/repository" } },
      { workflow_id: 4 },
      { event: "pull_request" },
      { status: "in_progress" },
      { conclusion: "cancelled" },
    ])
      expect(evaluateReleaseCi({ ...input, run: { ...run, ...mismatch } }).status).toBe("blocked");
  });
  it("allows light source generation but forbids tagging from light or incomplete coverage", () => {
    const light = jobs.slice(0, 2);
    expect(evaluateReleaseCi({ ...input, jobs: light, requireFull: false }).status).toBe("ready");
    expect(evaluateReleaseCi({ ...input, jobs: light }).reason).toBe(
      "release_ci_full_coverage_missing",
    );
    for (const missing of jobs)
      expect(
        evaluateReleaseCi({ ...input, jobs: jobs.filter((job) => job !== missing) }).status,
      ).toBe("blocked");
  });
  it("needs every test shard of the run's own matrix, whatever its count (ADR-0774)", () => {
    expect(workflowShards).toEqual(shardNames(workflowShards.length));
    expect(coversEveryTestShard(new Set(workflowShards))).toBe(true);
    // A run from before a shard count change is judged by the matrix it ran.
    expect(coversEveryTestShard(new Set(shardNames(4)))).toBe(true);
    for (const names of [
      [],
      workflowShards.slice(0, -1),
      [...shardNames(4), ...shardNames(6).slice(4)],
      [...shardNames(4), ...shardNames(6)],
      ["Tests (shard 1/1)", "Tests (shard 0/1)", "Tests (shard 1/2)"],
    ])
      expect(coversEveryTestShard(new Set(names))).toBe(false);
    const fourShardRun = jobs
      .filter((job) => !job.name.startsWith("Tests (shard "))
      .concat(shardNames(4).map((name) => ({ name, conclusion: "success" })));
    expect(evaluateReleaseCi({ ...input, jobs: fourShardRun }).status).toBe("ready");
  });

  it("tags only from a run that checked the committed release metadata exactly", () => {
    const withBuildSteps = (steps) =>
      jobs.map((job) => (job.name === "Release manifest and SBOM" ? { ...job, steps } : job));
    for (const steps of [
      undefined,
      [],
      [{ name: "Release metadata mode: generated", conclusion: "success" }],
      [{ name: "Release metadata mode: exact", conclusion: "skipped" }],
    ])
      expect(evaluateReleaseCi({ ...input, jobs: withBuildSteps(steps) }).reason).toBe(
        "release_ci_metadata_not_exact",
      );
    // Source generation does not tag, so it does not need an exact run.
    expect(
      evaluateReleaseCi({
        ...input,
        jobs: withBuildSteps([{ name: "Release metadata mode: generated", conclusion: "success" }]),
        requireFull: false,
      }).status,
    ).toBe("ready");
  });

  it("admits a main push with pending intent whose distribution checks were skipped", () => {
    // Pending release intent skips the distribution smoke checks; preparing the source does not
    // need them, so admission without `--full` takes the run (ADR-0741, decision 2).
    const pending = jobs.map((job) =>
      job.name === "Distribution smoke checks" ? { ...job, conclusion: "skipped" } : job,
    );
    expect(evaluateReleaseCi({ ...input, jobs: pending, requireFull: false })).toMatchObject({
      status: "ready",
      reason: "exact_main_ci_passed",
    });
  });

  it("refuses a superseded main push run by name, and only one whose receipt says so", () => {
    // The gate cancelled the run before its shards; its verification job named it superseded.
    const cancelled = { ...run, conclusion: "cancelled" };
    const recorded = [
      { name: "ESLint and Prettier", conclusion: "success" },
      { name: "Release manifest and SBOM", conclusion: "success" },
      ...workflowShards.map((name) => ({ name, conclusion: "skipped" })),
      {
        name: "CI verification (lervo-ci-v1)",
        conclusion: "success",
        steps: [
          { name: "Record complete verification disposition", conclusion: "success" },
          { name: supersededStep, conclusion: "success" },
        ],
      },
    ];
    for (const requireFull of [false, true])
      expect(evaluateReleaseCi({ ...input, run: cancelled, jobs: recorded, requireFull })).toEqual({
        status: "blocked",
        reason: "release_tests_superseded",
      });
    // A cancelled run without that step, or with it skipped, is only a run that did not pass.
    const unnamed = recorded.map((job) =>
      job.steps ? { ...job, steps: [{ ...job.steps[1], conclusion: "skipped" }] } : job,
    );
    for (const recordedJobs of [unnamed, jobs])
      expect(evaluateReleaseCi({ ...input, run: cancelled, jobs: recordedJobs }).reason).toBe(
        "release_ci_identity_or_result_invalid",
      );
    // Another revision's superseded run says nothing about this one.
    expect(
      evaluateReleaseCi({
        ...input,
        run: { ...cancelled, head_sha: "b".repeat(40) },
        jobs: recorded,
      }).reason,
    ).toBe("release_ci_identity_or_result_invalid");
    // Release preparation reads the run it was started for and names why it prepares nothing.
    const request = (path) => {
      if (path.endsWith("workflows/code-quality.yml")) return { id: 3 };
      if (path.endsWith("runs/7")) return cancelled;
      return { jobs: recorded, total_count: recorded.length };
    };
    expect(
      observeReleaseCi({ repository, revision, runId: 7, request, contains: () => true }),
    ).toEqual({ status: "blocked", reason: "release_tests_superseded" });
    // A run that failed is not read for jobs, and the result stays not found.
    const requested = [];
    const failed = (path) => {
      requested.push(path);
      if (path.endsWith("workflows/code-quality.yml")) return { id: 3 };
      return { ...run, conclusion: "failure" };
    };
    expect(
      observeReleaseCi({ repository, revision, runId: 7, request: failed, contains: () => true })
        .reason,
    ).toBe("release_exact_ci_not_found");
    expect(requested).toHaveLength(2);
  });

  it("reads the step that Code quality's verification job runs for a superseded run", async () => {
    const workflow = parse(
      await readFile(
        resolve(import.meta.dirname, "../../../.github/workflows/code-quality.yml"),
        "utf8",
      ),
    );
    const step = workflow.jobs.verification.steps.find(({ name }) => name === supersededStep);
    // `always()` keeps the step when the cancel lands while the job runs (ADR-0741, decision 1).
    // Only a newer main commit names it; a base change has its own step (ADR-0783).
    expect(step?.if).toBe("always() && steps.disposition.outputs.superseded-by == 'main_head'");
  });

  it("admits a dispatched preparation run only for the tag of a contained preparation", () => {
    const dispatched = {
      ...run,
      head_branch: "lervo/release-cli",
      event: "workflow_dispatch",
      actor: { login: "github-actions[bot]" },
    };
    expect(evaluateReleaseCi({ ...input, run: dispatched, prepared: true })).toMatchObject({
      status: "ready",
      reason: "exact_preparation_ci_passed",
    });
    // Without `prepared`, or for a source admission without full coverage, main is still required.
    expect(evaluateReleaseCi({ ...input, run: dispatched }).status).toBe("blocked");
    expect(
      evaluateReleaseCi({ ...input, run: dispatched, prepared: true, requireFull: false }).status,
    ).toBe("blocked");
    // ADR-0767: only the run release preparation dispatched with the Actions token admits. A run a
    // person dispatched, on a branch whose commit names the bot as its author, never does.
    for (const actor of [{ login: "kimjh96" }, { login: "lervo-release[bot]" }, undefined])
      expect(
        evaluateReleaseCi({ ...input, run: { ...dispatched, actor }, prepared: true }).status,
      ).toBe("blocked");
    // A push run on another branch never admits, prepared or not.
    expect(
      evaluateReleaseCi({ ...input, run: { ...run, head_branch: "feature" }, prepared: true })
        .status,
    ).toBe("blocked");
  });

  it("refuses a revision main does not contain before querying runs", () => {
    const requested = [];
    expect(
      observeReleaseCi({
        repository,
        revision,
        contains: () => false,
        request: (path) => {
          requested.push(path);
          return {};
        },
      }).reason,
    ).toBe("release_revision_not_on_main");
    expect(requested).toHaveLength(0);
  });

  it("admits a contained verified revision after main moved, reading main once", () => {
    // A later merge no longer supersedes a verified commit (ADR-0712).
    const requested = [];
    let containsCalls = 0;
    const request = (path) => {
      requested.push(path);
      if (path.endsWith("workflows/code-quality.yml")) return { id: 3 };
      if (path.endsWith("runs/7")) return run;
      expect(path).toContain("filter=latest");
      return { jobs, total_count: jobs.length };
    };
    const contains = (candidate) => {
      containsCalls += 1;
      return candidate === revision;
    };
    expect(
      observeReleaseCi({ repository, revision, runId: 7, requireFull: true, request, contains })
        .status,
    ).toBe("ready");
    expect(containsCalls).toBe(1);
    expect(requested).toHaveLength(3);
    expect(() =>
      observeReleaseCi({ repository, revision, runId: "../8", request, contains }),
    ).toThrow("release_ci_run_invalid");
  });

  it("reads containment from Git and never passes a Git failure", () => {
    const calls = [];
    const git = (status) => (args) => {
      calls.push(args.join(" "));
      if (args[0] === "merge-base" && status !== 0)
        throw Object.assign(new Error("git failed"), { status });
      return "";
    };
    expect(mainContains(revision, { git: git(0) })).toBe(true);
    expect(calls).toEqual([
      "fetch --quiet --no-tags origin refs/heads/main",
      `merge-base --is-ancestor ${revision} FETCH_HEAD`,
    ]);
    expect(mainContains(revision, { git: git(1) })).toBe(false);
    expect(() => mainContains(revision, { git: git(128) })).toThrow("git failed");
  });

  it("fails a blocked dispatched preparation with its reason and only warns after a main check", () => {
    // ADR-0781: run 48028960209 was dispatched, blocked on release_exact_ci_not_found, and ended
    // green with nothing prepared.
    const blocked = { status: "blocked", reason: "release_exact_ci_not_found" };
    const dispatched = blockedPreparationNotice({
      result: blocked,
      revision,
      eventName: "workflow_dispatch",
    });
    expect(dispatched.failed).toBe(true);
    expect(dispatched.annotation).toMatch(
      new RegExp(
        `^::error title=Release preparation blocked::release_exact_ci_not_found for ${revision};`,
        "u",
      ),
    );
    expect(dispatched.annotation).toContain(
      "Close a stale lervo/release-cli or lervo/release-ade candidate",
    );
    const superseded = blockedPreparationNotice({
      result: { status: "blocked", reason: "release_tests_superseded" },
      revision,
      eventName: "workflow_dispatch",
    });
    expect(superseded.annotation).toContain(
      "Close a stale lervo/release-cli or lervo/release-ade candidate",
    );
    // Another reason has no busy-main way back to name.
    const offMain = blockedPreparationNotice({
      result: { status: "blocked", reason: "release_revision_not_on_main" },
      revision,
      eventName: "workflow_dispatch",
    });
    expect(offMain.failed).toBe(true);
    expect(offMain.annotation).not.toContain("candidate");
    const afterMain = blockedPreparationNotice({
      result: blocked,
      revision,
      eventName: "workflow_run",
    });
    expect(afterMain.failed).toBe(false);
    expect(afterMain.annotation).toMatch(/^::warning title=Release preparation blocked::/u);
    expect(afterMain.annotation).not.toContain("candidate");
    expect(
      blockedPreparationNotice({
        result: { status: "ready", reason: "exact_main_ci_passed" },
        revision,
        eventName: "workflow_dispatch",
      }),
    ).toEqual({ annotation: "", failed: false });
  });

  it("ends a blocked dispatched --plan run red and a blocked main-check run green", async () => {
    // A Git that finds the revision off main blocks before any API read, so the command runs offline.
    const scratch = await mkdtemp(join(tmpdir(), "lervo-release-plan-"));
    try {
      const git = join(scratch, "git");
      await writeFile(git, '#!/bin/sh\n[ "$1" = merge-base ] && exit 1\nexit 0\n');
      await chmod(git, 0o755);
      const command = resolve(import.meta.dirname, "../commands/check-release-ci.mjs");
      for (const [eventName, status, level] of [
        ["workflow_dispatch", 1, "error"],
        ["workflow_run", 0, "warning"],
      ]) {
        const output = join(scratch, `${eventName}.out`);
        await writeFile(output, "");
        const result = spawnSync(process.execPath, [command, "--plan"], {
          encoding: "utf8",
          env: {
            PATH: scratch,
            GITHUB_REPOSITORY: repository,
            GITHUB_EVENT_NAME: eventName,
            GITHUB_OUTPUT: output,
            RELEASE_SOURCE_SHA: revision,
            GH_TOKEN: "",
          },
        });
        expect(result.status, `${eventName}: ${result.stderr}`).toBe(status);
        expect(result.stdout).toContain(
          `::${level} title=Release preparation blocked::release_revision_not_on_main for ${revision};`,
        );
        expect(await readFile(output, "utf8")).toBe(
          "status=blocked\nreason=release_revision_not_on_main\n",
        );
      }
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  });

  it("refuses a pin for anything but a full prepared tag admission before any read", () => {
    // The source admission and a tag without full coverage never accept a pull request's head.
    const command = resolve(import.meta.dirname, "../commands/check-release-ci.mjs");
    for (const flags of [[], ["--plan"], ["--prepared"], ["--full"]]) {
      const result = spawnSync(process.execPath, [command, ...flags], {
        encoding: "utf8",
        env: {
          PATH: process.env.PATH,
          GITHUB_REPOSITORY: repository,
          RELEASE_SOURCE_SHA: revision,
          RELEASE_PINNED_PULL_REQUEST: "1416",
          RELEASE_PINNED_HEAD: revision,
          // Any read would fail here, so only the refusal can be what ended the run.
          GH_TOKEN: "",
          GITHUB_OUTPUT: "/dev/null",
        },
      });
      expect(result.status, flags.join(" ")).not.toBe(0);
      expect(result.stderr, flags.join(" ")).toContain("release_pin_needs_prepared_tag");
      expect(result.stdout).toBe("");
    }
  });

  it("admits a pinned pull request only at the exact head its review approved", () => {
    // ADR-0767: a preparation is tagged from its open release pull request before it merges, and
    // only when it is the head the dispatch names, as `gh pr merge --match-head-commit` does.
    const open = {
      state: "open",
      base: { ref: "main", repo: { full_name: repository } },
      head: { sha: revision, repo: { full_name: repository } },
    };
    const calls = [];
    const read = (pull) => (path) => {
      calls.push(path);
      return pull;
    };
    const ask = (pull, { number = 1416, head = revision, at = revision } = {}) =>
      pullRequestPinned(at, { repository, number, head, request: read(pull) });
    expect(ask(open)).toBe(true);
    expect(calls).toEqual([`repos/${repository}/pulls/1416`]);
    // A commit under the approved head, or a head pushed after the approval, is never tagged.
    calls.length = 0;
    expect(ask(open, { at: "b".repeat(40) })).toBe(false);
    expect(calls).toEqual([]);
    expect(ask({ ...open, head: { ...open.head, sha: "c".repeat(40) } })).toBe(false);
    // A closed or merged pull, another base, or a fork's head never admits.
    for (const pull of [
      { ...open, state: "closed" },
      { ...open, base: { ...open.base, ref: "release" } },
      { ...open, base: { ref: "main", repo: { full_name: "fork/repo" } } },
      { ...open, head: { ...open.head, repo: { full_name: "fork/repo" } } },
      null,
    ])
      expect(ask(pull)).toBe(false);
    // A value that is not a pull request number or a full commit SHA is refused before any read.
    calls.length = 0;
    for (const number of ["0", "1;true", "../1", "1234567890"])
      expect(() => ask(open, { number })).toThrow("release_pull_request_invalid");
    for (const head of ["", "a".repeat(39), "A".repeat(40), `${revision}\n`])
      expect(() => ask(open, { head })).toThrow("release_pinned_head_invalid");
    expect(calls).toEqual([]);
  });
});

it("renders observed generation evidence and leaves candidate verification open", () => {
  const body = renderReleasePrBody({
    repository,
    sourceRevision: revision,
    releaseRevision: "b".repeat(40),
    planId: `relprep_${"c".repeat(24)}`,
    runId: 7,
  });
  expect(body.startsWith("## Summary")).toBe(true);
  expect(body).toContain(
    "Full tests, quality checks, knowledge lint, and distribution verification are pending",
  );
  expect(body).toContain("- [ ] Relevant tests");
  for (const section of [
    "Scope and authority",
    "Contract and architecture",
    "Release impact",
    "Verification",
    "Knowledge and documentation",
    "Risk and recovery",
    "Checklist",
  ])
    expect(body).toContain(`## ${section}`);
  expect(body).not.toContain("pnpm check` and");
});

it("preserves user-owned PR text and refuses to overwrite unmarked or ambiguous bodies", () => {
  const coordinates = {
    repository,
    sourceRevision: revision,
    releaseRevision: "b".repeat(40),
    planId: `relprep_${"c".repeat(24)}`,
    runId: 7,
  };
  const existingBody = `${renderReleasePrBody(coordinates)}\nOwner review: preserve this decision.\n`;
  const updated = renderReleasePrBody({ ...coordinates, runId: 8, existingBody });
  expect(updated).toContain("generation run 8");
  expect(updated.endsWith("Owner review: preserve this decision.\n")).toBe(true);
  for (const body of ["User-authored proposal", existingBody + existingBody])
    expect(() => renderReleasePrBody({ ...coordinates, existingBody: body })).toThrow(
      "release_pr_body_ownership_unknown",
    );
});

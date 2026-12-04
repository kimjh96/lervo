import { describe, expect, it } from "vitest";

import { evaluateReleaseCi } from "../lib/ci-release-admission.mjs";
import { mainContains, observeReleaseCi } from "../lib/ci-release-observation.mjs";
import { renderReleasePrBody } from "../lib/release-pr-body.mjs";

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
  ...[1, 2, 3, 4].map((shard) => `Tests (shard ${shard}/4)`),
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

  it("admits a dispatched preparation run only for the tag of a contained preparation", () => {
    const dispatched = { ...run, head_branch: "lervo/release-cli", event: "workflow_dispatch" };
    expect(evaluateReleaseCi({ ...input, run: dispatched, prepared: true })).toMatchObject({
      status: "ready",
      reason: "exact_preparation_ci_passed",
    });
    // Without `prepared`, or for a source admission without full coverage, main is still required.
    expect(evaluateReleaseCi({ ...input, run: dispatched }).status).toBe("blocked");
    expect(
      evaluateReleaseCi({ ...input, run: dispatched, prepared: true, requireFull: false }).status,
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

import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";
import { parse } from "yaml";

import { readProofRecording } from "../lib/ci-proof-recording.mjs";

const workflow = resolve(import.meta.dirname, "../../../.github/workflows/test-proof-shadow.yml");

const ownRun = (id) => ({ id, head_repository: { full_name: "o/r" } });
const shard = (status) => ({ name: "Tests (shard 1/6)", status });
const WHOLE = { coverage: "full", testSelection: "full" };
const recording = ({
  ref = "refs/heads/main",
  plan = WHOLE,
  runs = [],
  jobs = {},
  fails,
  eventName = "push",
  proofs,
}) =>
  readProofRecording({
    repository: "o/r",
    runId: "7",
    ref,
    plan,
    eventName,
    proofs,
    api: async (path) => {
      if (fails) throw new Error("HTTP 502");
      const id = /runs\/(\d+)\/jobs/u.exec(path)?.[1];
      return id === undefined ? { workflow_runs: runs } : { jobs: jobs[id] };
    },
  });

describe("which run records functions (ADR-1183, step 3)", () => {
  it("is a run of every test on main, and no other", async () => {
    expect(await recording({})).toEqual({ records: true });
    // A run that GitHub is asked about would answer with the code of an unread list.
    for (const other of [
      { ref: "refs/heads/landing/1" },
      { ref: "refs/pull/7/merge" },
      { plan: { ...WHOLE, testSelection: "affected" } },
      { plan: { ...WHOLE, coverage: "targeted" } },
    ])
      expect(await recording({ ...other, fails: true })).toEqual({ records: false });
  });

  it("is every run whose passes a later choice takes, once the choice decides (ADR-1211)", async () => {
    const ref = "refs/heads/landing/1";
    const run = (over) => recording({ ref, eventName: "pull_request", fails: true, ...over });
    const unproven = { coverage: "full", testSelection: "unproven" };
    for (const plan of [unproven, WHOLE])
      expect(await run({ plan, proofs: "on" })).toEqual({ records: true });
    for (const other of [
      { plan: unproven, proofs: "observe" },
      // A release candidate's pull request keeps its units.
      { plan: { ...WHOLE, testSelection: "affected" }, proofs: "on" },
      { plan: { coverage: "documentation_only", testSelection: "none" }, proofs: "on" },
      { proofs: "on", eventName: "workflow_dispatch" },
    ])
      expect(await run(other)).toEqual({ records: false });
  });

  it("stops while an earlier run of main still tests, and says so", async () => {
    const jobs = { 5: [{ name: "Plan verification", status: "completed" }, shard("in_progress")] };
    expect(await recording({ runs: [ownRun(7), ownRun(5)], jobs })).toEqual({
      records: false,
      code: "ci_proof_recording_stopped",
      detail: "run 5 still tests main",
    });
    // A push that took a landing's pass has no test job, and a newer run stops itself.
    const landed = {
      5: [{ name: "Plan verification", status: "in_progress" }],
      9: [shard("queued")],
    };
    expect(await recording({ runs: [ownRun(9), ownRun(5)], jobs: landed })).toEqual({
      records: true,
    });
    expect(await recording({ runs: [ownRun(5)], jobs: { 5: [shard("completed")] } })).toEqual({
      records: true,
    });
  });

  it("records nothing when GitHub does not say, and never fails the plan", async () => {
    expect(await recording({ fails: true })).toEqual({
      records: false,
      code: "ci_proof_recording_unread",
      detail: "HTTP 502",
    });
  });
});

describe("the sweeps of the function shadow", () => {
  it("only read GitHub, run one at a time, and are asked for by no other workflow", async () => {
    const { on, permissions, concurrency, jobs } = parse(await readFile(workflow, "utf8"));
    expect(Object.keys(on)).toEqual(["schedule", "workflow_dispatch"]);
    expect(permissions).toEqual({ contents: "read", actions: "read" });
    expect(concurrency).toEqual({ group: "test-proof-shadow", "cancel-in-progress": false });
    for (const [name, job] of Object.entries(jobs)) {
      expect(job.permissions, name).toBeUndefined();
      for (const { uses } of job.steps.filter((step) => step.uses))
        expect(uses, name).toMatch(/@[a-f0-9]{40}$/u);
    }
    expect(jobs.find.if).toContain("github.ref == 'refs/heads/main'");
  });

  it("run a pull request's code without a token, and lose no other tree when one fails", async () => {
    const { jobs } = parse(await readFile(workflow, "utf8"));
    expect(JSON.stringify(jobs.try)).not.toMatch(/github\.token|secrets\./u);
    expect(jobs.try.strategy).toMatchObject({ "fail-fast": false, "max-parallel": 2 });
    for (const { uses, with: inputs } of Object.values(jobs).flatMap(({ steps }) => steps))
      if (uses?.startsWith("actions/checkout@")) expect(inputs["persist-credentials"]).toBe(false);
    expect(jobs.mark.needs).toEqual(["find", "try"]);
    expect(jobs.mark.if).toBe("${{ !cancelled() && needs.find.result == 'success' }}");
    // The next sweep finds the state by this name on main.
    expect(jobs.mark.steps.at(-1).with).toMatchObject({
      name: "lervo-ci-proof-shadow",
      "retention-days": 90,
    });
  });
});

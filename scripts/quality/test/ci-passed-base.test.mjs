import { describe, expect, it } from "vitest";

import { EARLIER_ATTEMPT_LIMIT, passedBase, readPassedBase } from "../lib/ci-passed-base.mjs";

const base = "a".repeat(40);
const other = "b".repeat(40);
const verification = (tested, { conclusion = "success", step = conclusion } = {}) => ({
  name: "CI verification (lervo-ci-v1)",
  labels: ["ubuntu-24.04"],
  conclusion,
  steps: [
    { name: "Set up job", conclusion: "success" },
    { name: `Passed on base: ${tested}`, conclusion: step },
  ],
});
const read = async (attempts, attempt) => {
  const paths = [];
  const result = await readPassedBase({
    api: async (path) => {
      paths.push(path);
      const jobs = attempts[Number(/attempts\/(\d+)\//u.exec(path)[1])];
      if (jobs instanceof Error) throw jobs;
      return jobs && { total_count: jobs.length, jobs };
    },
    repository: "o/r",
    runId: "7",
    attempt,
  });
  return { result, paths };
};

describe("the base an earlier attempt passed on (ADR-1035)", () => {
  it("reads the base only from a verification that passed", () => {
    expect(passedBase([{ name: "Tests" }, verification(base)])).toBe(base);
    expect(passedBase([verification(base, { conclusion: "failure" })])).toBeNull();
    expect(passedBase([verification(base, { conclusion: "failure", step: "success" })])).toBeNull();
    expect(passedBase([verification(base, { step: "skipped" })])).toBeNull();
    for (const tested of ["", "main", "a".repeat(39)])
      expect(passedBase([verification(tested)]), tested).toBeNull();
    expect(passedBase([{ ...verification(base), steps: undefined }])).toBeNull();
    // A hold on the head joins the run's jobs under the same name, without labels or steps.
    expect(passedBase([{ ...verification(other), labels: [] }, verification(base)])).toBe(base);
    expect(passedBase([])).toBeNull();
  });

  it("takes the newest earlier attempt that passed", async () => {
    const failed = [verification(other, { conclusion: "failure" })];
    const { result, paths } = await read(
      { 1: [verification(other)], 2: [verification(base)], 3: failed },
      4,
    );
    expect(result).toEqual({ status: "read", base });
    expect(paths).toEqual([
      "repos/o/r/actions/runs/7/attempts/3/jobs?per_page=100",
      "repos/o/r/actions/runs/7/attempts/2/jobs?per_page=100",
    ]);
  });

  it("says none when no attempt passed, and reads a bounded number of them", async () => {
    const failed = Array.from({ length: 30 }, () => [
      verification(base, { conclusion: "failure" }),
    ]);
    expect((await read(failed, 3)).result).toEqual({ status: "none" });
    expect((await read(failed, 25)).paths).toHaveLength(EARLIER_ATTEMPT_LIMIT);
  });

  it("says unread instead of falling back to an older pass", async () => {
    const attempts = { 1: [verification(base)], 2: new Error("HTTP 502") };
    expect((await read(attempts, 3)).result).toEqual({ status: "unread", detail: "HTTP 502" });
    expect((await read({ 1: [verification(base)] }, 3)).result).toEqual({
      status: "unread",
      detail: "the answer for attempt 2 holds no job list",
    });
    const partial = await readPassedBase({
      api: async () => ({ total_count: 101, jobs: [{ name: "Tests" }] }),
      repository: "o/r",
      runId: "7",
      attempt: 2,
    });
    expect(partial).toEqual({
      status: "unread",
      detail: "attempt 1 lists more jobs than one page",
    });
  });
});

import { describe, expect, it } from "vitest";

import { CheckForgeError, failedStepOutput, ghCheckForge } from "../src/check-forge.js";

const commit = "a".repeat(40);
/** Answers each `gh api` call by the first key its path holds. */
const forge = (answers: Record<string, string | Error>, asked: string[] = []) =>
  ghCheckForge("/repo", async (args) => {
    const path = args.find((arg) => arg.startsWith("repos/"))!;
    asked.push(path);
    const key = Object.keys(answers).find((each) => path.includes(each));
    const answer = key === undefined ? new Error(`unexpected ${path}`) : answers[key]!;
    if (answer instanceof Error) throw answer;
    return answer;
  });
/** What `gh` rejects with: its exit code and its own words. */
const ghError = (code: number | string, stderr: string) =>
  Object.assign(new Error(`Command failed: ${stderr}`), { code, stderr });
const lines = (...values: object[]) => values.map((value) => JSON.stringify(value)).join("\n");
const said = (summary: string | null, url: string | null) => JSON.stringify({ summary, url });
const stamp = "2026-12-22T10:00:00.0000000Z ";
const log = [
  "##[group]Run pnpm test",
  "pnpm test",
  "##[endgroup]",
  "\u001b[31mFAIL\u001b[0m /home/runner/work/lervo/lervo/apps/cli/test/a.test.ts",
  "##[error]Process completed with exit code 1.",
  "##[group]Run cleanup",
  "##[endgroup]",
  "clean",
]
  .map((line) => `${stamp}${line}`)
  .join("\n");

describe("the GitHub check reader (ADR-0896)", () => {
  it.each([
    ["completed", "success", "passed"],
    ["completed", "failure", "failed"],
    ["completed", "timed_out", "failed"],
    ["completed", "cancelled", "cancelled"],
    ["completed", "skipped", "none"],
    ["completed", "a_new_word", "none"],
    ["in_progress", null, null],
  ])("reads a run that is %s with %s as %s", async (status, conclusion, outcome) => {
    const line = JSON.stringify({
      id: 7,
      name: "Test",
      status,
      conclusion,
      startedAt: "2026-12-22T10:00:00Z",
      completedAt: null,
      suite: 3,
      url: "https://github.com/o/r/actions/runs/1/job/7",
    });
    const workflow = lines({ id: 1, suite: 3, workflow: 5, attempt: 1 });
    const answers = { "check-runs": `${line}\n`, "actions/runs?": workflow };
    expect(await forge(answers).checks(commit)).toEqual([
      {
        id: "7",
        group: "3/1",
        // Which workflow a job is of is asked only when something failed.
        check: outcome === "failed" ? "workflow/5/Test" : "suite/3/Test",
        name: "Test",
        report: false,
        outcome,
        startedAt: "2026-12-22T10:00:00Z",
        completedAt: null,
      },
    ]);
  });

  it("tells a check posted for another run from a job that ran", async () => {
    const line = JSON.stringify({ id: 7, name: "Gate", url: "https://github.com/o/r/runs/7" });
    expect(await forge({ "check-runs": line }).checks(commit)).toMatchObject([{ report: true }]);
  });

  describe("which check a run is of", () => {
    const job = (id: number, suite: number, conclusion = "failure") => ({
      id,
      name: "build",
      status: "completed",
      conclusion,
      suite,
      url: `https://github.com/o/r/actions/runs/${suite}/job/${id}`,
    });
    const checks = async (workflowRuns: object[], jobs: object[] = []) =>
      (
        await forge({
          "check-runs": lines(job(1, 10), job(2, 20, "success")),
          "actions/runs?": lines(...workflowRuns),
          "/jobs?": lines(...jobs),
        }).checks(commit)
      ).map(({ check, group }) => [check, group]);

    it("is the same when an event ran the workflow again in another suite", async () => {
      const same = [10, 20].map((suite) => ({ id: suite, suite, workflow: 5, attempt: 1 }));
      expect(await checks(same)).toEqual([
        ["workflow/5/build", "10/1"],
        ["workflow/5/build", "20/1"],
      ]);
    });

    it("differs for a job of the same name in another workflow, and when none is known", async () => {
      const two = [10, 20].map((suite) => ({ id: suite, suite, workflow: suite, attempt: 1 }));
      expect((await checks(two)).map(([check]) => check)).toEqual([
        "workflow/10/build",
        "workflow/20/build",
      ]);
      expect((await checks([])).map(([check]) => check)).toEqual([
        "suite/10/build",
        "suite/20/build",
      ]);
    });

    it("keeps the attempts of one workflow run apart", async () => {
      const rerun = [{ id: 10, suite: 10, workflow: 5, attempt: 2 }];
      expect((await checks(rerun, [{ id: 1, attempt: 2 }]))[0]).toEqual([
        "workflow/5/build",
        "10/2",
      ]);
    });
  });

  it("asks for every attempt, so a rerun can be told from the failure before it", async () => {
    const asked: string[] = [];
    expect(await forge({ "check-runs": "" }, asked).checks(commit)).toEqual([]);
    expect(asked[0]).toContain("filter=all");
  });

  it("takes the reason from annotations, then the summary, then the failed step", async () => {
    const annotated = { "/annotations": "src/a.ts:3 is wrong\n" };
    expect(await forge(annotated).reason("7")).toBe("src/a.ts:3 is wrong");
    const summary = { "/annotations": "", "check-runs/7": said("The gate failed", null) };
    expect(await forge(summary).reason("7")).toBe("The gate failed");
    const job = said("", "https://github.com/o/r/actions/runs/1/job/42");
    const logged = { "/annotations": "", "check-runs/7": job, "jobs/42/logs": log };
    expect(await forge(logged).reason("7")).toBe(
      "FAIL apps/cli/test/a.test.ts\nProcess completed with exit code 1.",
    );
    const nothing = { "/annotations": "", "check-runs/7": said(null, "https://ci.example/1") };
    expect(await forge(nothing).reason("7")).toBeNull();
  });

  it.each([
    ["ENOENT", "", "forge_tool_missing"],
    [4, "To get started with GitHub CLI, please run:  gh auth login", "forge_signed_out"],
    [1, "gh: Bad credentials (HTTP 401)", "forge_signed_out"],
    [1, "no git remotes found", "forge_unsupported"],
    [
      1,
      "none of the git remotes configured for this repository point to a known GitHub host.",
      "forge_unsupported",
    ],
    [1, "gh: Not Found (HTTP 404)", "forge_refused"],
    [1, "gh: Resource not accessible by integration (HTTP 403)", "forge_refused"],
    [1, "gh: API rate limit exceeded for user ID 1. (HTTP 403)", "forge_rate_limited"],
    [1, "gh: You have exceeded a secondary rate limit. (HTTP 403)", "forge_rate_limited"],
    [1, "gh: Too Many Requests (HTTP 429)", "forge_rate_limited"],
    [1, "gh: Gone (HTTP 410)", "forge_gone"],
    [1, "gh: No commit found for SHA (HTTP 422)", "forge_rejected"],
    [1, "gh: Server Error (HTTP 502)", "forge_unanswered"],
    [1, "error connecting to git.internal", "forge_unanswered"],
  ])("rejects exit %s with %j as %s, never with what gh printed", async (exit, words, code) => {
    const failing = forge({ "check-runs": ghError(exit, `${words} ghp_secret`) });
    for (const read of [failing.checks(commit), failing.reason("7")]) {
      const error = (await read.catch((reason: unknown) => reason)) as CheckForgeError;
      expect(error).toBeInstanceOf(CheckForgeError);
      expect(error.code).toBe(code);
      expect(error.message).toMatch(new RegExp(`^${code}: `, "u"));
      expect(error.message).not.toContain("ghp_secret");
    }
  });

  it("finds no output in a log without an error", () => {
    expect(failedStepOutput(`${stamp}##[endgroup]\n${stamp}fine`)).toBeNull();
  });
});

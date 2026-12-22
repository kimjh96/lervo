import { describe, expect, it } from "vitest";

import { failedStepOutput, ghCheckForge } from "../src/check-forge.js";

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
    expect(await forge({ "check-runs": `${line}\n` }).checks(commit)).toEqual([
      {
        id: "7",
        group: "3",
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

  it("rejects with fixed words, never with what gh printed", async () => {
    const secret = new Error("token ghp_secret at git.internal");
    const failing = forge({ "check-runs": secret });
    await expect(failing.checks(commit)).rejects.toThrow(/gh auth status/u);
    await expect(failing.checks(commit)).rejects.not.toThrow(/secret/u);
    await expect(failing.reason("7")).rejects.toThrow(/gh auth status/u);
  });

  it("finds no output in a log without an error", () => {
    expect(failedStepOutput(`${stamp}##[endgroup]\n${stamp}fine`)).toBeNull();
  });
});

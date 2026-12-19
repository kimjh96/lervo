import { describe, expect, it } from "vitest";

import { ghCommitCheckRuns } from "../src/commit-check-runs.js";

const COMMIT = "c".repeat(40);

describe("ghCommitCheckRuns (ADR-0846)", () => {
  it("asks gh for the commit's check runs and reads one run per line", async () => {
    const asked: string[][] = [];
    const read = ghCommitCheckRuns("/repo", 5_000, async (args) => {
      asked.push(args);
      return [
        '{"name":"Tests","status":"completed","conclusion":"success","url":"https://ci/1"}',
        '{"name":"Build","status":"in_progress","conclusion":null,"url":"https://ci/2"}',
        "",
      ].join("\n");
    });
    expect(await read(COMMIT)).toEqual([
      { name: "Tests", status: "completed", conclusion: "success", url: "https://ci/1" },
      { name: "Build", status: "in_progress", conclusion: null, url: "https://ci/2" },
    ]);
    expect(asked).toEqual([
      [
        "api",
        `repos/{owner}/{repo}/commits/${COMMIT}/check-runs?per_page=100`,
        "--paginate",
        "--jq",
        ".check_runs[] | {name, status, conclusion, url: .html_url}",
      ],
    ]);
  });

  it("refuses anything but a full commit ID before gh runs", async () => {
    let ran = false;
    const read = ghCommitCheckRuns("/repo", 5_000, async () => {
      ran = true;
      return "";
    });
    await expect(read("main")).rejects.toThrow("Not a full commit ID: main");
    expect(ran).toBe(false);
  });

  it("rejects with gh's own failure", async () => {
    const read = ghCommitCheckRuns("/repo", 5_000, async () => {
      throw new Error("HTTP 422: No commit found for SHA");
    });
    await expect(read(COMMIT)).rejects.toThrow("HTTP 422: No commit found for SHA");
  });
});

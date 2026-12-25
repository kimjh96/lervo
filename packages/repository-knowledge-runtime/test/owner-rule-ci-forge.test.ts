import { describe, expect, it, vi } from "vitest";

import { CheckForgeError } from "../src/check-forge-error.js";
import { ghOwnerRuleCiForge } from "../src/owner-rule-ci-forge.js";

const FILE = "commit-convention.yml";
const DAY = "2026-12-06";
const page = (total: number, ids: number[]) =>
  `${JSON.stringify({ total, runs: ids.map((id) => ({ id, attempt: 1, completed: true })) })}\n`;
const ids = (from: number, count: number) => Array.from({ length: count }, (_, at) => from + at);
const windowOf = (args: string[]) => /created=([^&]+)/u.exec(args[1]!)![1]!;

describe("the forge read of a day's workflow runs (ADR-0785, ADR-0959)", () => {
  it("asks gh for the day's runs and every attempt's jobs, through every page", async () => {
    const run = vi.fn(async (args: string[]) =>
      args[1]!.includes("/jobs")
        ? `${JSON.stringify({ id: 1, name: "commitlint", conclusion: "success", completedAt: "2026-12-06T10:00:00Z" })}\n`
        : `${page(3, [11, 12])}${page(3, [13])}`,
    );
    const github = ghOwnerRuleCiForge("/repo", run);
    expect((await github.runs(FILE, DAY)).map((each) => each.id)).toEqual([11, 12, 13]);
    expect(await github.jobs(11)).toEqual([
      { id: 1, name: "commitlint", conclusion: "success", completedAt: "2026-12-06T10:00:00Z" },
    ]);
    expect(run.mock.calls.map(([args]) => args.slice(0, 4))).toEqual([
      [
        "api",
        "repos/{owner}/{repo}/actions/workflows/commit-convention.yml/runs?created=2026-12-06T00:00:00Z..2026-12-06T23:59:59Z&per_page=100",
        "--paginate",
        "--jq",
      ],
      [
        "api",
        "repos/{owner}/{repo}/actions/runs/11/jobs?filter=all&per_page=100",
        "--paginate",
        "--jq",
      ],
    ]);
  });

  it("halves a window GitHub counts more runs in than it lists", async () => {
    const run = vi.fn(async (args: string[]) => {
      const window = windowOf(args);
      if (window === "2026-12-06T00:00:00Z..2026-12-06T23:59:59Z") return page(1163, ids(1, 1000));
      return window.startsWith("2026-12-06T00:00:00Z")
        ? page(600, ids(1, 600))
        : page(563, ids(601, 563));
    });
    const runs = await ghOwnerRuleCiForge("/repo", run).runs(FILE, DAY);
    expect(new Set(runs.map((each) => each.id)).size).toBe(1163);
    // The halves meet without a gap or an overlap.
    expect(run.mock.calls.map(([args]) => windowOf(args))).toEqual([
      "2026-12-06T00:00:00Z..2026-12-06T23:59:59Z",
      "2026-12-06T00:00:00Z..2026-12-06T11:59:59Z",
      "2026-12-06T12:00:00Z..2026-12-06T23:59:59Z",
    ]);
  });

  it("fails with a code when the listing is short of GitHub's own count, and reads a day of none", async () => {
    const answer = (text: string) => ghOwnerRuleCiForge("/repo", async () => text).runs(FILE, DAY);
    await expect(answer(page(3, [11, 12]))).rejects.toMatchObject({ code: "forge_incomplete" });
    await expect(answer("")).rejects.toMatchObject({ code: "forge_incomplete" });
    // A second that alone holds too many cannot be split, and is not taken as whole.
    await expect(answer(page(1163, ids(1, 1000)))).rejects.toMatchObject({
      code: "forge_incomplete",
    });
    expect(await answer(page(0, []))).toEqual([]);
  });

  it("keeps gh's own words, which can name a credential, out of the failure", async () => {
    const github = ghOwnerRuleCiForge("/repo", async () => {
      throw new Error("gh: HTTP 401 for token ghp_secret");
    });
    const failure = await github.runs(FILE, DAY).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(CheckForgeError);
    expect(String(failure)).not.toContain("ghp_secret");
  });
});

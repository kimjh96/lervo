import { expect, it } from "vitest";
import { RepositorySnapshotError } from "@lervo/orchestrator";
import { RepositoryKnowledgeError } from "@lervo/repository-knowledge";

import { knowledgeWorkerFailureLine } from "../src/knowledge-worker-failure.js";

const stamp = { at: "2026-12-19T00:00:00.000Z", pid: 4242, cliVersion: "0.103.0" };
const conditions = { loadAverage: 24.31, cycles: { running: 2, waiting: 5 } };
const end = " [load 24.31, cycles running 2, waiting 5]\n";
const lead = "2026-12-19T00:00:00.000Z pid 4242 lervo 0.103.0 ";

it("names the changed source of a typed failure and shortens the repository root", () => {
  expect(
    knowledgeWorkerFailureLine(
      new RepositoryKnowledgeError(
        "source_bytes_changed",
        "/work/repo/docs/specs/runtime.md changed during the scan.",
      ),
      "/work/repo",
      stamp,
      conditions,
      "convergence",
    ),
  ).toBe(
    lead +
      "Knowledge convergence failed in /work/repo: source_bytes_changed (./docs/specs/runtime.md changed during the scan.)" +
      end,
  );
});

it("keeps typed detail on one bounded line", () => {
  const line = knowledgeWorkerFailureLine(
    new RepositoryKnowledgeError(
      "knowledge_source_unsafe",
      `docs/a.md escapes\nthe root ${"x".repeat(500)}`,
    ),
    "/work/repo",
    stamp,
    conditions,
    "convergence",
  );
  expect(
    line.startsWith(
      lead + "Knowledge convergence failed in /work/repo: knowledge_source_unsafe (docs/a.md",
    ),
  ).toBe(true);
  expect(line.trimEnd()).not.toMatch(/[\r\n]/u);
  // The stamp leads the line and the conditions end it; the bound holds for what is between them.
  expect(line.endsWith(end)).toBe(true);
  expect(line.length - lead.length - end.length).toBeLessThan(400);
});

it("says why Git ignored paths were unavailable instead of the bare code", () => {
  expect(
    knowledgeWorkerFailureLine(
      new RepositorySnapshotError(
        "Git ignored paths are unavailable: git ls-files --others --ignored was stopped at its own 10000 ms limit.",
        undefined,
        "git_ignored_paths_unavailable",
      ),
      "/work/repo",
      stamp,
      conditions,
      "convergence",
    ),
  ).toBe(
    lead +
      "Knowledge convergence failed in /work/repo: git_ignored_paths_unavailable (Git ignored paths are unavailable: git ls-files --others --ignored was stopped at its own 10000 ms limit.)" +
      end,
  );
});

it("names a failed health refresh as itself, not as failed convergence", () => {
  expect(
    knowledgeWorkerFailureLine(
      { code: "git_ignored_paths_unavailable" },
      "/work/repo",
      stamp,
      conditions,
      "health_refresh",
    ),
  ).toBe(
    `${lead}Repository health refresh failed in /work/repo: git_ignored_paths_unavailable${end}`,
  );
});

it("names an error without a code by its names alone, and the step it belongs to (ADR-1114)", () => {
  const error = Object.assign(new Error("ENOENT: /Users/someone/private/file"), {
    code: "Not A Code",
    stack: "Error: ENOENT: /Users/someone/private/file\n    at readStore (/w/dist/a.js:1:2)",
  });
  expect(knowledgeWorkerFailureLine(error, "/work/repo", stamp, conditions, "memory_canon")).toBe(
    `${lead}Check of agents' memory against owner rules failed in /work/repo: unclassified_failure (Error in readStore)${end}`,
  );
  expect(
    knowledgeWorkerFailureLine(
      { code: "knowledge_source_unsafe" },
      "/work/repo",
      stamp,
      conditions,
      "convergence",
    ),
  ).toBe(`${lead}Knowledge convergence failed in /work/repo: knowledge_source_unsafe${end}`);
});

it("labels a host resident scan failure that belongs to no checkout", () => {
  expect(
    knowledgeWorkerFailureLine(
      { code: "repository_registry_invalid" },
      "",
      stamp,
      conditions,
      "host_scan",
    ),
  ).toBe(`${lead}Host knowledge resident scan failed: repository_registry_invalid${end}`);
});

it("names the record of a refresh apart from the refresh", () => {
  const error = Object.assign(new Error("/secret"), { code: "EACCES" });
  expect(
    knowledgeWorkerFailureLine(error, "/work/repo", stamp, conditions, "health_refresh_record"),
  ).toContain("Record of the repository health refresh failed in /work/repo: ");
});

it("ends both kinds of Git time limit line with the load and the cycles", () => {
  const error = new RepositorySnapshotError(
    "Git ignored paths are unavailable: git ls-files was stopped at its own 10000 ms limit.",
    undefined,
    "git_ignored_paths_unavailable",
  );
  for (const failed of ["convergence", "health_refresh"] as const)
    expect(
      knowledgeWorkerFailureLine(error, "/work/repo", stamp, conditions, failed).endsWith(
        `10000 ms limit.)${end}`,
      ),
    ).toBe(true);
});

it("writes a load and cycles it could not read as unknown", () => {
  expect(
    knowledgeWorkerFailureLine(
      { code: "source_bytes_changed" },
      "/work/repo",
      stamp,
      {
        loadAverage: null,
        cycles: null,
      },
      "convergence",
    ),
  ).toBe(
    `${lead}Knowledge convergence failed in /work/repo: source_bytes_changed [load unknown, cycles running unknown, waiting unknown]\n`,
  );
});

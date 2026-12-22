import { expect, it } from "vitest";
import { RepositorySnapshotError } from "@lervo/orchestrator";
import { RepositoryKnowledgeError } from "@lervo/repository-knowledge";

import { knowledgeWorkerFailureLine } from "../src/knowledge-worker-failure.js";

const stamp = { at: "2026-12-19T00:00:00.000Z", pid: 4242, cliVersion: "0.103.0" };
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
    ),
  ).toBe(
    lead +
      "Knowledge convergence failed in /work/repo: source_bytes_changed (./docs/specs/runtime.md changed during the scan.)\n",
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
  );
  expect(
    line.startsWith(
      lead + "Knowledge convergence failed in /work/repo: knowledge_source_unsafe (docs/a.md",
    ),
  ).toBe(true);
  expect(line.trimEnd()).not.toMatch(/[\r\n]/u);
  // The stamp leads the line; the bound holds for what follows it.
  expect(line.length - lead.length).toBeLessThan(400);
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
    ),
  ).toBe(
    lead +
      "Knowledge convergence failed in /work/repo: git_ignored_paths_unavailable (Git ignored paths are unavailable: git ls-files --others --ignored was stopped at its own 10000 ms limit.)\n",
  );
});

it("names a failed health refresh as itself, not as failed convergence", () => {
  expect(
    knowledgeWorkerFailureLine(
      { code: "git_ignored_paths_unavailable" },
      "/work/repo",
      stamp,
      "health_refresh",
    ),
  ).toBe(`${lead}Repository health refresh failed in /work/repo: git_ignored_paths_unavailable\n`);
});

it("keeps native errors and invalid codes code-only", () => {
  expect(
    knowledgeWorkerFailureLine(
      Object.assign(new Error("ENOENT: /Users/someone/private/file"), { code: "Not A Code" }),
      "/work/repo",
      stamp,
    ),
  ).toBe(`${lead}Knowledge convergence failed in /work/repo: unclassified_failure\n`);
  expect(knowledgeWorkerFailureLine({ code: "knowledge_source_unsafe" }, "/work/repo", stamp)).toBe(
    `${lead}Knowledge convergence failed in /work/repo: knowledge_source_unsafe\n`,
  );
});

it("labels a host resident scan failure that belongs to no checkout", () => {
  expect(knowledgeWorkerFailureLine({ code: "repository_registry_invalid" }, "", stamp)).toBe(
    `${lead}Host knowledge resident scan failed: repository_registry_invalid\n`,
  );
});

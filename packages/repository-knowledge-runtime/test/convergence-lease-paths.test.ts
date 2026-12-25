import { execFile } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { afterEach, describe, expect, it, vi } from "vitest";

import { listAssignments, MAXIMUM_ASSIGNMENT_EXPECTED_PATHS } from "@lervo/agent-workforce";

import { convergenceLeasePaths } from "../src/convergence-write-scope.js";
import { runAutonomousKnowledgeWorker } from "../src/worker.js";
import { fixture } from "./fixture.js";

// Keeps the real decision and records what the assignment asks it.
vi.mock(import("../src/convergence-write-scope.js"), async (original) => {
  const actual = await original();
  return { ...actual, convergenceLeasePaths: vi.fn(actual.convergenceLeasePaths) };
});

const files = (count: number, name: (index: number) => string) =>
  Array.from({ length: count }, (_, index) => name(index));
const under = (scope: string, path: string) => path === scope || path.startsWith(`${scope}/`);

describe("the paths an assignment claims", () => {
  it("names each file while the assignment can hold them", () => {
    const paths = files(MAXIMUM_ASSIGNMENT_EXPECTED_PATHS, (index) => `docs/a/${index}.md`);
    expect(convergenceLeasePaths([...paths, paths[0]!], ["docs"])).toEqual([...paths].sort());
  });

  it("claims the deepest folders past that, and keeps every file covered", () => {
    const generated = files(130, (index) => `state/current/concepts/${index % 10}/${index}.yaml`);
    const paths = [...generated, "AGENTS.md", "docs/guide.md", "docs/other.md"];
    const claimed = convergenceLeasePaths(paths, ["AGENTS.md", "docs", "state/current"]);
    expect(claimed.length).toBeLessThanOrEqual(MAXIMUM_ASSIGNMENT_EXPECTED_PATHS);
    expect(claimed).toEqual(
      expect.arrayContaining(["AGENTS.md", "docs/guide.md", "docs/other.md"]),
    );
    for (const path of paths) expect(claimed.some((scope) => under(scope, path))).toBe(true);
  });

  it("never claims a folder outside the agent's responsibility", () => {
    const paths = files(130, (index) => `docs/a/${index}.md`);
    // Only the files themselves are the agent's, so no folder may stand for them.
    expect(convergenceLeasePaths(paths, paths)).toEqual([...paths].sort());
  });
});

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

it(
  "applies a first layout plan that writes more files than an assignment holds",
  { timeout: 300_000 },
  async () => {
    const parent = [".lervo", "AGENTS.md", "CLAUDE.md", "README.md", "docs"];
    const f = await fixture(true, false, false, 0, 4, parent);
    cleanups.push(async () => {
      await f.storage.close();
      await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    });
    // Each document adds one generated concept file.
    for (let folder = 0; folder < 10; folder++) {
      const directory = resolve(f.root, `docs/specs/area-${folder}`);
      await mkdir(directory, { recursive: true });
      for (let index = 0; index < 14; index++)
        await writeFile(
          resolve(directory, `part-${index}.md`),
          `# Part ${folder}.${index}\n\nPart ${folder}.${index} works locally.\n`,
        );
    }
    const identity = ["-c", "user.name=Test", "-c", "user.email=test@lervo.invalid"];
    const git = (...args: string[]) =>
      promisify(execFile)("git", ["-C", f.root, ...identity, ...args]);
    await git("add", "docs");
    await git("commit", "-m", "documents");

    const writer = async () =>
      (await listAssignments(f.root)).find(
        (item) => item.convergence?.stage === "assessment" && item.accessMode === "write",
      );
    vi.mocked(convergenceLeasePaths).mockClear();
    for (let cycle = 0; cycle < 6 && (await writer())?.status !== "completed"; cycle++)
      await runAutonomousKnowledgeWorker({
        storage: f.storage,
        workerId: `many-${cycle}`,
        provider: "claude",
        executable: f.executable,
        maximumStages: 1,
        admissionDirectory: f.admissionDirectory,
      });

    const written = f.events
      .list({ limit: 1_000, types: ["knowledge.materialization.applied"] })
      .map((event) => event.payload as { createdCount: number; updatedCount: number });
    // The plan is past the bound, or this proves nothing.
    expect(
      Math.max(...written.map((item) => item.createdCount + item.updatedCount)),
    ).toBeGreaterThan(MAXIMUM_ASSIGNMENT_EXPECTED_PATHS);
    const assignment = (await writer())!;
    expect(assignment.status).toBe("completed");
    expect(assignment.expectedPaths.length).toBeLessThanOrEqual(MAXIMUM_ASSIGNMENT_EXPECTED_PATHS);
    // The plan's writer acts within its parent's responsibility, so a folder may stand for files
    // only there, never anywhere in the repository.
    const pastTheBound = vi
      .mocked(convergenceLeasePaths)
      .mock.calls.filter(([paths]) => paths.length > MAXIMUM_ASSIGNMENT_EXPECTED_PATHS);
    expect(pastTheBound.length).toBeGreaterThan(0);
    for (const [, responsibility] of pastTheBound) expect(responsibility).toEqual(parent);
    for (const claimed of assignment.expectedPaths)
      expect(parent.some((scope) => under(scope, claimed))).toBe(true);
  },
);

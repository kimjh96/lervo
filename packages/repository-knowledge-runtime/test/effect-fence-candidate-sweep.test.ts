import { rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { assessCanonicalization, sha256 } from "@lervo/repository-knowledge";

import { inspectAutonomousKnowledgeStatus } from "../src/status.js";
import { sweepSourceFences } from "./effect-fence-sweep.js";
import { fixture } from "./fixture.js";

// Every refusal is recorded where it is raised, so the sweep can tell which fence refused.
vi.mock("../src/failure.js", async (load) =>
  (await import("./fence-refusal-recorder.js")).recordingFailureModule(
    await load<typeof import("../src/failure.js")>(),
  ),
);

const fixtures: Awaited<ReturnType<typeof fixture>>[] = [];
afterEach(async () => {
  for (const f of fixtures.splice(0)) {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

it(
  "refuses the reviewed candidate transition when only exact fences observe the repository",
  { timeout: 900_000 },
  async () => {
    const f = await fixture(true);
    fixtures.push(f);
    await writeFile(resolve(f.root, "src.ts"), "export const localRuntime = true;\n");
    const assessment = await assessCanonicalization({
      repositoryRoot: f.root,
      beforeRevision: sha256("before"),
      afterRevision: sha256("after"),
      beforeFiles: {},
      afterFiles: { "src.ts": sha256("export const localRuntime = true;\n") },
      disposition: "canonical_sources_current",
      now: new Date(),
    });
    expect(assessment.candidate).not.toBeNull();
    const result = await sweepSourceFences({
      f,
      mutatedPath: "src.ts",
      cycles: 40,
      at: "exact",
      inject: () => true,
      done: async () => (await inspectAutonomousKnowledgeStatus(f.storage)).baselineCurrent,
    });
    expect(result.violations).toEqual([]);
    expect(result.injected.some((site) => site.startsWith("candidate-resolution.ts"))).toBe(true);
  },
);

import { rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";

import {
  converge,
  fenceProviderObservations,
  gap,
  git,
  resetGap,
} from "./effect-fence-await-gap-scene.js";
import { assessCanonicalization, sha256 } from "@lervo/repository-knowledge";
import { fixture } from "./fixture.js";

const fixtures: Awaited<ReturnType<typeof fixture>>[] = [];
beforeEach(resetGap);
afterEach(async () => {
  for (const f of fixtures.splice(0)) {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

async function canonicalScenario() {
  const f = await fixture(true, true);
  fixtures.push(f);
  fenceProviderObservations(f);
  await writeFile(resolve(f.root, "src/runtime.ts"), "export const maximumBackgroundCalls = 3;\n");
  Object.assign(gap, { root: f.root, path: "src/runtime.ts" });
  return f;
}

it.each(["integrated_ledger", "integration_sync"])(
  "fences every durable write after an edit during %s",
  { timeout: 600_000 },
  async (label) => {
    const f = await canonicalScenario();
    // A developer commit puts HEAD ahead of the integration ref, so preflight fast-forwards it.
    if (label === "integration_sync") {
      await writeFile(resolve(f.root, "notes.md"), "# Notes\n");
      git(f.root, "add", "notes.md");
      git(f.root, "commit", "-qm", "developer change");
    }
    gap.edit = label;
    await converge(f, 40);
    expect(gap.fired).toBe(true);
    expect(gap.observations).toBeGreaterThan(0);
    expect(gap.violations).toEqual([]);
  },
);

it(
  "fences the candidate transition after an edit while the candidates are listed",
  { timeout: 600_000 },
  async () => {
    const f = await fixture(true);
    fixtures.push(f);
    await writeFile(resolve(f.root, "src.ts"), "export const localRuntime = true;\n");
    await assessCanonicalization({
      repositoryRoot: f.root,
      beforeRevision: sha256("before"),
      afterRevision: sha256("after"),
      beforeFiles: {},
      afterFiles: { "src.ts": sha256("export const localRuntime = true;\n") },
      disposition: "canonical_sources_current",
      now: new Date(),
    });
    Object.assign(gap, { root: f.root, path: "src.ts", edit: "candidate_list" });
    await converge(f, 30);
    expect(gap.fired).toBe(true);
    expect(gap.violations).toEqual([]);
  },
);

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

it.each(["provider_call", "normalization_review"])(
  "fences every durable write after an edit during %s",
  { timeout: 600_000 },
  async (label) => {
    const f = await canonicalScenario();
    gap.edit = label;
    await converge(f, 40);
    expect(gap.fired).toBe(true);
    expect(gap.observations).toBeGreaterThan(0);
    expect(gap.violations).toEqual([]);
  },
);

it(
  "fences the smaller normalization candidate after an edit during a timed-out review",
  { timeout: 600_000 },
  async () => {
    const f = await fixture(true);
    fixtures.push(f);
    await writeFile(
      resolve(f.root, "docs/specs/storage.md"),
      "# Storage\n\nThe runtime keeps durable history in the local event store.\n",
    );
    git(f.root, "add", "docs/specs/storage.md");
    git(f.root, "commit", "-qm", "add storage spec");
    Object.assign(gap, {
      root: f.root,
      path: "docs/specs/storage.md",
      edit: "normalization_timeout",
    });
    await converge(f, 30);
    expect(gap.fired).toBe(true);
    expect(gap.violations).toEqual([]);
  },
);

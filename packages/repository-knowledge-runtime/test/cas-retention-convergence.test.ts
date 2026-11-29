import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { sha256 } from "@lervo/repository-knowledge";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { compactProjectConvergenceArtifacts } from "../src/cas-retention.js";
import { REFERENCE_SCAN_LIMITS, REPORT_READ_LIMITS } from "../src/cas-retention-budget.js";
import { retentionFixture } from "./cas-retention-fixture.js";

// ADR-0668: a store larger than one slice's budget still converges, slice by slice.
type Fixture = Awaited<ReturnType<typeof retentionFixture>>;
const fixtures: Fixture[] = [];
const scanLimits = { ...REFERENCE_SCAN_LIMITS };
const reportLimits = { ...REPORT_READ_LIMITS };
beforeEach(() => {
  // Small enough that each part of a pass needs several slices.
  Object.assign(REFERENCE_SCAN_LIMITS, { maximumReads: 40 });
  Object.assign(REPORT_READ_LIMITS, { maximumReads: 25 });
});
afterEach(async () => {
  Object.assign(REFERENCE_SCAN_LIMITS, scanLimits);
  Object.assign(REPORT_READ_LIMITS, reportLimits);
  vi.restoreAllMocks();
  for (const f of fixtures.splice(0)) await f.dispose();
});

async function fixture() {
  const f = await retentionFixture();
  fixtures.push(f);
  vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-29T00:00:00Z"));
  // A report store with no report for any hash, as on WSL, so every lookup is an absence.
  const storage = {
    ...f.storage,
    events: { ...f.storage.events, reports: { getReport: () => null } },
  } as typeof f.storage;
  return { f, storage };
}

/** Slices until a pass finishes with nothing left; each slice's observation is returned. */
async function slices(storage: Fixture["storage"], bound = 400) {
  const observed = [];
  for (let slice = 0; slice < bound; slice++) {
    const observation = await compactProjectConvergenceArtifacts(storage);
    observed.push(observation!);
    if (observation?.status === "collected" && observation.remaining === false) return observed;
  }
  throw new Error("Retention did not converge within the bound.");
}

it(
  "converges across slices over many state files and report lookups",
  { timeout: 60_000 },
  async () => {
    const { f, storage } = await fixture();
    const { obsolete, kept } = await f.settled("many");
    const state = resolve(f.storage.paths.knowledgeState, "many");
    await mkdir(state, { recursive: true });
    // Far more files than one slice reads, one of which names the kept artifact again.
    for (let index = 0; index < 300; index++)
      await writeFile(
        resolve(state, `${index}.json`),
        JSON.stringify(index === 150 ? { kept: kept.uri } : { index }),
      );
    // Hashes no CAS object holds, each a report lookup.
    for (let index = 0; index < 120; index++)
      f.event("context.report.recorded", { reportHash: sha256(`absent ${index}`) });
    const observed = await slices(storage);
    expect(observed.length).toBeGreaterThan(5);
    // Every slice advanced, so none counted a stall.
    expect(observed.every((observation) => observation.stalledPasses === undefined)).toBe(true);
    expect(observed.at(-1)).toMatchObject({ status: "collected", remaining: false });
    expect(observed.reduce((sum, observation) => sum + observation.removedObjects, 0)).toBe(1);
    expect(await f.artifacts.has(obsolete.uri)).toBe(false);
    expect(await f.artifacts.has(kept.uri)).toBe(true);
  },
);

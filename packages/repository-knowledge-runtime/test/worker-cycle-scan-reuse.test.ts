import { rm } from "node:fs/promises";

import { observeProcessCost } from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it } from "vitest";

import { runAutonomousKnowledgeWorker } from "../src/worker.js";
import { fixture } from "./fixture.js";

const fixtures: Awaited<ReturnType<typeof fixture>>[] = [];
afterEach(async () => {
  for (const f of fixtures.splice(0)) {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true });
  }
});

/** Repository scans one worker cycle reads, counted by the scanner's own cost scope. */
async function cycleScans(f: Awaited<ReturnType<typeof fixture>>, turn: number) {
  const observer = observeProcessCost();
  try {
    const result = await runAutonomousKnowledgeWorker({
      storage: f.storage,
      workerId: `scan-reuse-${turn}`,
      provider: "claude",
      executable: f.executable,
      admissionDirectory: f.admissionDirectory,
      maximumProviderCallsPerTurn: 1,
    });
    // Scopes nest under the stage that scanned, such as `convergence/discover/scan`.
    const calls = (name: string) =>
      Object.entries(observer.snapshot().scopes)
        .filter(([scope]) => scope.split("/").at(-1) === name)
        .reduce((total, [, scope]) => total + scope.calls, 0);
    return { result, scans: calls("scan"), reuseChecks: calls("scan_reuse_check") };
  } finally {
    observer.close();
  }
}

describe("knowledge worker cycle scan reuse (ADR-0705)", () => {
  it(
    "shares one scan among a cycle's inspections while the repository is unchanged",
    { timeout: 180_000 },
    async () => {
      const f = await fixture(true);
      fixtures.push(f);
      const cycles = [];
      for (let turn = 0; turn < 32; turn++) {
        const cycle = await cycleScans(f, turn);
        cycles.push(cycle);
        if (
          cycle.result.status === "processed" &&
          cycle.result.convergence.state === "idle" &&
          cycle.result.convergence.lastVerifiedCurrency !== null
        )
          break;
      }
      const settled = cycles.at(-1)!;
      expect(settled.result).toMatchObject({ status: "processed", convergence: { state: "idle" } });
      // Before ADR-0705 the cycle that verified currency read the repository 32 times, once for
      // each discovery, currency, layout, instruction bridge, lint, and freshness inspection.
      expect(settled.scans).toBeLessThanOrEqual(2);
      expect(settled.reuseChecks).toBeGreaterThan(0);
      // Every working cycle before it also shares its scans (137 scans in all before, 30 after).
      expect(cycles.reduce((total, cycle) => total + cycle.scans, 0)).toBeLessThanOrEqual(40);
    },
  );
});

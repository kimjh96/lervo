import { randomUUID } from "node:crypto";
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
async function cycleScans(
  f: Awaited<ReturnType<typeof fixture>>,
  turn: number,
  executable: string = f.executable,
) {
  const observer = observeProcessCost();
  try {
    const result = await runAutonomousKnowledgeWorker({
      storage: f.storage,
      workerId: `scan-reuse-${turn}`,
      provider: "claude",
      executable,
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

describe("knowledge worker cycle scan reuse (ADR-0706)", () => {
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
      // Before ADR-0706 the cycle that verified currency read the repository 32 times, once for
      // each discovery, currency, layout, instruction bridge, lint, and freshness inspection.
      expect(settled.scans).toBeLessThanOrEqual(2);
      expect(settled.reuseChecks).toBeGreaterThan(0);
      // Every working cycle before it also shares its scans (137 scans in all before, 30 after).
      expect(cycles.reduce((total, cycle) => total + cycle.scans, 0)).toBeLessThanOrEqual(40);
    },
  );
});

/** An event that changes no repository byte, as the team's turns append all day. */
function appendTeamEvent(f: Awaited<ReturnType<typeof fixture>>): void {
  f.events.append({
    eventId: `evt_${randomUUID().replaceAll("-", "")}`,
    projectId: f.storage.manifest.projectId,
    runId: `run_${randomUUID().replaceAll("-", "")}`,
    sessionId: `ses_${randomUUID().replaceAll("-", "")}`,
    occurredAt: new Date().toISOString(),
    actor: { kind: "system" },
    schemaVersion: 4,
    policyVersion: `sha256:${"0".repeat(64)}`,
    type: "knowledge.integration_target.absorbed",
    payload: {
      previousTarget: "a".repeat(40),
      mergeBase: "b".repeat(40),
      newTarget: "c".repeat(40),
      absorbedPathCount: 1,
      droppedPathCount: 0,
      pathSetHash: `sha256:${"d".repeat(64)}`,
      occurredAt: new Date().toISOString(),
    },
  } as never);
}

describe("a waiting worker re-reads nothing between cycles (ADR-0715)", () => {
  it(
    "scans an unchanged repository in none of its later waiting cycles, whatever events arrive",
    { timeout: 180_000 },
    async () => {
      const f = await fixture(true);
      fixtures.push(f);
      // No admitted provider: like a resident held on its team, every cycle waits and discovers.
      const unavailable = "/nonexistent/claude";
      const cycles = [];
      for (let turn = 0; turn < 4; turn++) {
        if (turn > 0) appendTeamEvent(f);
        cycles.push(await cycleScans(f, turn, unavailable));
      }
      for (const cycle of cycles)
        expect(cycle.result).toMatchObject({
          status: "processed",
          convergence: { state: "waiting_authority", reason: "provider_not_admitted" },
        });
      // Before ADR-0715 each of these cycles scanned the repository twice to rediscover the same
      // waiting obligation; the kept observation answers them without reading it again.
      expect(cycles.slice(2).map((cycle) => cycle.scans)).toEqual([0, 0]);
    },
  );
});

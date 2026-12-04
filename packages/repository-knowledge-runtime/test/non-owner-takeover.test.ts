import { rm } from "node:fs/promises";
import { resolve } from "node:path";

import { afterEach, expect, it } from "vitest";

import { ConvergenceOwnership } from "../src/convergence-owner.js";
import { CONVERGENCE_OWNER_HOST_PATH } from "../src/convergence-owner-host.js";
import { startAutonomousKnowledgeWorker } from "../src/loop.js";
import { fixture } from "./fixture.js";
import { writeHostConfig } from "./convergence-owner-hosts.js";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function until(condition: () => Promise<boolean> | boolean, timeout: number) {
  const deadline = Date.now() + timeout;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error("Timed out waiting for the resident.");
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 25));
  }
}

it(
  "runs a full owner cycle as soon as the same loop turns from non-owner to owner (ADR-0599)",
  { timeout: 180_000 },
  async () => {
    const f = await fixture(true);
    cleanups.push(async () => {
      await f.storage.close();
      await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    });
    // ADR-0694: a hand-written configuration that still names the retired Hub keeps this host a
    // non-owner until the operator removes it.
    await writeHostConfig(f.root, { hostId: `hst_${"2".repeat(32)}`, label: "mac", mode: "hub" });

    // Cycle results are a union per status; the test reads only `status` and `owner.role`.
    const cycles: Record<string, unknown>[] = [];
    const failures: unknown[] = [];
    let wake: () => void = () => undefined;
    const stop = startAutonomousKnowledgeWorker({
      storage: f.storage,
      workerId: "mac-takeover",
      provider: "claude",
      executable: f.executable,
      admissionDirectory: f.admissionDirectory,
      subscribe: (notify) => {
        wake = notify;
        return () => undefined;
      },
      wakeDebounceMilliseconds: 1,
      onCycle: (result) => cycles.push(result as unknown as Record<string, unknown>),
      onFailure: (error) => failures.push(error),
      intervalMilliseconds: 100,
      ownership: new ConvergenceOwnership({ storage: f.storage, provider: "claude" }),
    });
    try {
      // The non-owner cycle fences on the Git-free digest and reports why it is not the owner.
      await until(() => cycles.length >= 1, 60_000);
      expect(cycles[0]).toMatchObject({
        status: "waiting_owner",
        owner: { role: "unverifiable", reason: "convergence_owner_hub_retired" },
      });
      // The operator removes the file; the next observation owns standalone.
      await rm(resolve(f.root, CONVERGENCE_OWNER_HOST_PATH));
      const before = cycles.length;
      wake();
      await until(() => cycles.length > before, 120_000);
      // The first cycle after the takeover is the owner's own full cycle, not another wait: it
      // inspects convergence, which only an owner does (ADR-0597).
      expect(cycles[before]!.status).not.toBe("waiting_owner");
      expect(cycles[before]).toHaveProperty("convergence.transport", "ready");
      expect(failures).toEqual([]);
    } finally {
      await stop();
    }
  },
);

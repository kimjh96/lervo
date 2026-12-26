// ADR-0793 with ADR-0587: a convergence suite waiting for a host check slot stops waiting when
// convergence stops or an upgrade waits, and runs nothing; once admitted, it runs to its end.
// Found in review of 68747fc05: the wait heard only the cycle signal, which an upgrade never
// aborts, so the resident held full-cycle admission in the slot line and the upgrade's own
// 15-minute wait ran out behind it. Each test takes its own slot directory: a ticket one test
// leaves waiting would hold the next test's line.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { openHostCheckSlots } from "@lervo/node-work-admission";

const ran: string[] = [];
let suiteMilliseconds = 0;
vi.mock("@lervo/verification", () => ({
  runVerificationSuite: vi.fn(async () => {
    ran.push("suite");
    await new Promise((resolve) => setTimeout(resolve, suiteMilliseconds));
    return { result: "observed" };
  }),
}));
vi.mock("../src/source-observation.js", () => ({
  convergenceSourceObservation: () => ({
    evidence: async () => ({ snapshotHash: "r".repeat(64), sources: [] }),
  }),
}));
vi.mock("../src/verification-source-changes.js", () => ({
  withVerificationSourceChanges: async (
    _store: unknown,
    _observe: unknown,
    run: (capture: unknown) => Promise<unknown>,
  ) => ({ result: await run(async () => "r".repeat(64)), resultArtifact: { contentHash: "x" } }),
}));
vi.mock("../src/default-knowledge-suite.js", () => ({ loadConvergenceSuite: async () => ({}) }));
// The stage first asks the owner's login shell for its PATH, which takes as long as the owner's
// startup files do (up to 8 s before it gives up). These tests time the slot wait, not that shell.
vi.mock("../src/tool-environment.js", () => ({
  toolEnvironment: async () => ({ environment: process.env, detected: false }),
}));
vi.mock("../src/verification-outcome.js", () => ({
  assertConvergenceVerificationPassed: () => {},
}));

const { verifyConvergenceEffect } = await import("../src/stage-verification.js");

let directory = "";
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "lervo-check-slot-wait-"));
  vi.stubEnv("LERVO_CHECK_SLOT_DIRECTORY", directory);
  ran.length = 0;
  suiteMilliseconds = 0;
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(directory, { recursive: true, force: true });
});

const authority = {
  delegation: { verification: [{ suiteId: "suite" }] },
  assertCurrent: async () => {},
};

function stageContext(signal: AbortSignal, yieldToUpgrade?: () => Promise<boolean>) {
  return {
    storage: { paths: { repositoryRoot: "/repository" }, artifacts: {} },
    signal,
    ...(yieldToUpgrade === undefined ? {} : { yieldToUpgrade }),
  };
}

/** A session's heavy check holds the host's only slot until the returned release. */
function sessionHoldsTheOnlySlot(): () => void {
  const store = openHostCheckSlots();
  store.setCap(1);
  expect(store.poll("session-check", process.pid, Date.now()).standing.admitted).toBe(true);
  const keep = setInterval(() => store.refresh("session-check", process.pid, Date.now()), 1000);
  return () => {
    clearInterval(keep);
    store.release("session-check");
    store.close();
  };
}

const settled = (stage: Promise<unknown>) =>
  stage.then(
    () => "verified",
    (error: { code?: string; message?: string }) => error.code ?? error.message ?? String(error),
  );
const after = (milliseconds: number) =>
  new Promise((resolve) => setTimeout(() => resolve("still waiting"), milliseconds));

it("stops waiting for a host check slot once an upgrade waits, as a provider call does", async () => {
  const release = sessionHoldsTheOnlySlot();
  try {
    const context = stageContext(new AbortController().signal, async () => true);
    const stage = settled(verifyConvergenceEffect(context as never, authority as never, "h"));
    expect(await Promise.race([stage, after(5000)])).toBe("knowledge_capacity_unavailable");
    expect(ran).toEqual([]);
  } finally {
    release();
  }
  const store = openHostCheckSlots();
  try {
    expect(store.snapshot(Date.now())).toMatchObject({ holding: 0, waiting: 0 });
  } finally {
    store.close();
  }
}, 30_000);

it("stops waiting for a host check slot when convergence stops, and runs nothing", async () => {
  const release = sessionHoldsTheOnlySlot();
  try {
    const stop = new AbortController();
    const context = stageContext(stop.signal);
    const stage = settled(verifyConvergenceEffect(context as never, authority as never, "h"));
    setTimeout(() => stop.abort(new Error("convergence stopped")), 1500);
    expect(await Promise.race([stage, after(6000)])).toBe("convergence stopped");
    expect(ran).toEqual([]);
  } finally {
    release();
  }
}, 30_000);

it("runs an admitted suite to its end when an upgrade starts waiting during it", async () => {
  suiteMilliseconds = 2500;
  const startedAt = Date.now();
  // No upgrade waits at admission; one waits once the suite has run for a moment.
  const context = stageContext(
    new AbortController().signal,
    async () => Date.now() - startedAt > 500,
  );
  const stage = settled(verifyConvergenceEffect(context as never, authority as never, "h"));
  expect(await stage).toBe("verified");
  expect(ran).toEqual(["suite"]);
}, 30_000);

// ADR-0793 with ADR-0587, through the real convergence owner: the seal's suite
// (`verifyCanonicalWorkspace`) and the integrator's candidate suite each stop waiting for a host
// check slot once an upgrade waits. The stage then waits with `knowledge_capacity_unavailable`, and
// the same obligation integrates in a later cycle. Found in review of 61cdc24c6: only
// `verifyConvergenceEffect`'s yield was tested, and a yielded candidate releases its attempt, so a
// retry had to be shown to plan a new generation instead of replaying the released plan.
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as workforce from "@lervo/agent-workforce";
import { openHostCheckSlots } from "@lervo/node-work-admission";
import * as orchestrator from "@lervo/orchestrator";
import {
  CANONICAL_TARGET,
  INTEGRATED_REQUIREMENT,
  canonicalIntegrationFixture,
} from "./canonical-integration-fixture.js";
import { canonicalProviderCalls } from "./canonical-integration-provider.js";

// `reviewKnowledgeJson` is replaced; see `canonicalIntegrationFixture().converge`.
vi.mock("../src/provider-call.js", async () => ({
  reviewKnowledgeJson: (await import("./canonical-integration-provider.js")).canonicalFixtureReview,
}));

type Harness = Awaited<ReturnType<typeof canonicalIntegrationFixture>>;
const harnesses: Harness[] = [];
let slotDirectory = "";
beforeEach(async () => {
  // A ticket one test leaves would hold the next test's line.
  slotDirectory = await mkdtemp(join(tmpdir(), "lervo-integration-yield-slots-"));
  vi.stubEnv("LERVO_CHECK_SLOT_DIRECTORY", slotDirectory);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  canonicalProviderCalls.length = 0;
  for (const { f } of harnesses.splice(0)) {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
  await rm(slotDirectory, { recursive: true, force: true });
});

/**
 * A session's heavy check holds the host's only slot until the returned release, and an upgrade
 * waits while a suite waits behind it. Both end on their own after 20 s, so a suite that never
 * yields runs late and the test fails on its assertions instead of hanging.
 *
 * The upgrade waits only once a suite waits for the slot. A read-only repository observation
 * earlier in the cycle also yields to a waiting upgrade (ADR-0832), and the cycle then rethrows
 * the preemption for the worker to yield; on a slow runner that observation outlived the first
 * one-second poll and the cycle ended before the seal's suite was reached (run 50489001804).
 */
function upgradeWaitsBehindASessionCheck(harness: Harness): () => void {
  const store = openHostCheckSlots();
  store.setCap(1);
  expect(store.poll("session-check", process.pid, Date.now()).standing.admitted).toBe(true);
  const keep = setInterval(() => store.refresh("session-check", process.pid, Date.now()), 1000);
  let held = true;
  harness.context.yieldToUpgrade = async () => held && store.snapshot(Date.now()).waiting > 0;
  const release = () => {
    if (!held) return;
    held = false;
    clearInterval(keep);
    clearTimeout(safety);
    store.release("session-check");
    store.close();
  };
  const safety = setTimeout(release, 20_000);
  return release;
}

/**
 * The target generation and lease each integration plan was made for, in order. `beforeFirst`
 * runs once, as the first plan is made.
 */
function recordPlans(beforeFirst: () => void = () => {}) {
  const planned: { generation: number; leaseId: string }[] = [];
  const plan = orchestrator.planWorkspaceIntegrationCandidate;
  vi.spyOn(orchestrator, "planWorkspaceIntegrationCandidate").mockImplementation(async (input) => {
    if (planned.length === 0) beforeFirst();
    planned.push({ generation: input.targetGeneration, leaseId: input.leaseId });
    return plan(input);
  });
  return planned;
}

/** Each state and failure code the owner recorded for `canonical_integration`, oldest first. */
const integrationStages = ({ f }: Harness) =>
  f.events
    .list({ limit: 1000 })
    .filter(
      (event) =>
        event.type === "repository.knowledge.stage.recorded" &&
        event.payload.stage === "canonical_integration",
    )
    .map((event) => [event.payload.state, event.payload.failureCode ?? null]);

const verificationEvents = ({ f }: Harness) =>
  f.events
    .list({ limit: 1000 })
    .filter((event) => event.type.startsWith("verification."))
    .map((event) => event.type);

const attempts = async ({ f }: Harness) =>
  (await workforce.listWorkspaceIntegrationAttempts(f.root))
    .map((attempt) => [attempt.targetGeneration, attempt.state])
    .sort();

/** The yielded stage waits for admission; it is neither a failed check nor a retry budget. */
const WAITING = {
  state: "waiting_authority",
  reason: "knowledge_capacity_unavailable",
  activeStage: "canonical_integration",
};

async function expectIntegrated(harness: Harness, status: unknown) {
  expect(status).toMatchObject({ state: "idle", outstanding: 0 });
  expect(await readFile(resolve(harness.f.root, CANONICAL_TARGET), "utf8")).toContain(
    INTEGRATED_REQUIREMENT,
  );
}

it(
  "yields the integrator's candidate suite to a waiting upgrade, then integrates the same obligation",
  { timeout: 90_000 },
  async () => {
    const harness = await canonicalIntegrationFixture();
    harnesses.push(harness);
    let release = () => {};
    // The seal's suite already ran; the candidate's suite meets the held slot.
    const planned = recordPlans(() => (release = upgradeWaitsBehindASessionCheck(harness)));

    expect(await harness.converge()).toMatchObject(WAITING);
    release();
    expect(integrationStages(harness).at(-1)).toEqual([
      "waiting_authority",
      "knowledge_capacity_unavailable",
    ]);
    // The suite never ran: its start was recorded and nothing completed it.
    expect(verificationEvents(harness)).toEqual(["verification.started"]);
    expect(await attempts(harness)).toEqual([[1, "released"]]);

    const status = await harness.converge();
    // A new lease planned the next generation; the released plan was not replayed.
    expect(planned.map((item) => item.generation)).toEqual([1, 2]);
    expect(new Set(planned.map((item) => item.leaseId)).size).toBe(2);
    expect(await attempts(harness)).toEqual([
      [1, "released"],
      [2, "integrated"],
    ]);
    expect(verificationEvents(harness)).toEqual([
      "verification.started",
      "verification.started",
      "verification.completed",
    ]);
    await expectIntegrated(harness, status);
  },
);

it(
  "yields the seal's suite to a waiting upgrade before any candidate, then integrates the same obligation",
  { timeout: 90_000 },
  async () => {
    const harness = await canonicalIntegrationFixture();
    harnesses.push(harness);
    const planned = recordPlans();
    const release = upgradeWaitsBehindASessionCheck(harness);

    expect(await harness.converge()).toMatchObject(WAITING);
    release();
    // The writer's seal stopped in its suite's wait: no candidate was planned.
    expect(planned).toEqual([]);
    expect(await attempts(harness)).toEqual([]);
    const writer = (await workforce.listAssignments(harness.f.root)).find((assignment) =>
      assignment.taskType.startsWith("knowledge.convergence.canonical_integration."),
    );
    expect(writer).toMatchObject({
      status: "failed",
      failureCode: "knowledge_capacity_unavailable",
    });

    const status = await harness.converge();
    expect(planned.map((item) => item.generation)).toEqual([1]);
    expect(await attempts(harness)).toEqual([[1, "integrated"]]);
    await expectIntegrated(harness, status);
  },
);

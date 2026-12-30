import { mkdir, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import type { KnowledgeConvergenceStatus } from "@lervo/repository-knowledge";
import { withRepositoryKnowledgeWorkerLock } from "@lervo/repository-knowledge-compiler";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ConvergenceOwnerVerdict } from "../src/convergence-owner-verdict.js";
import { runConvergenceTurn } from "../src/convergence-turn.js";
import { runCycleIntake, type CycleIntake } from "../src/cycle-intake.js";
import { runDocumentUpkeep } from "../src/document-upkeep.js";
import type { DocumentFreshnessCycleResult } from "../src/freshness-stage.js";
import { runReservedFreshnessCycle } from "../src/freshness-write-route.js";
import {
  readMaintenanceObservation,
  recordMaintenanceObservation,
} from "../src/maintenance-observation.js";
import {
  MAINTENANCE_SCHEDULE_PATH,
  reserveFreshnessPreparation,
  turnBeginsWithConvergence,
} from "../src/maintenance-schedule.js";
import { runNonOwnerCycle } from "../src/non-owner-cycle.js";
import { observeTerminalSkillsUnlessUpgradeWaits } from "../src/terminal-skill-observation.js";
import { runAutonomousKnowledgeWorker } from "../src/worker.js";
import { fixture } from "./fixture.js";

// ADR-1053: the steps are ports here, so each case sees their order and decides where the turn
// ends. The schedule that carries the order from one turn to the next is the real one.
vi.mock("../src/convergence-turn.js", () => ({ runConvergenceTurn: vi.fn() }));
vi.mock("../src/cycle-intake.js", () => ({ runCycleIntake: vi.fn() }));
vi.mock("../src/document-upkeep.js", () => ({ runDocumentUpkeep: vi.fn() }));
vi.mock("../src/freshness-write-route.js", () => ({ runReservedFreshnessCycle: vi.fn() }));
vi.mock("../src/non-owner-cycle.js", () => ({ runNonOwnerCycle: vi.fn() }));
vi.mock("../src/terminal-skill-observation.js", () => ({
  observeTerminalSkillsUnlessUpgradeWaits: vi.fn(),
}));

const settled: KnowledgeConvergenceStatus = {
  transport: "ready",
  state: "idle",
  outstanding: 0,
  oldestAgeMilliseconds: null,
  activeStage: null,
  reason: null,
  debtCounts: null,
  lastVerifiedCurrency: null,
};
const NORMAL = ["skills", "intake", "convergence", "upkeep"];
const CONVERGENCE_FIRST = ["convergence", "intake", "upkeep", "skills"];

let steps: string[];
/** The step after which another repository waits, so the turn gives way at the next boundary. */
let givesWayAfter: string | null;
const waiting = async () => givesWayAfter !== null && steps.includes(givesWayAfter);
const step =
  <T>(name: string, result: T) =>
  async () => {
    steps.push(name);
    return result;
  };

const fixtures: Awaited<ReturnType<typeof fixture>>[] = [];
beforeEach(() => {
  steps = [];
  givesWayAfter = null;
  vi.mocked(observeTerminalSkillsUnlessUpgradeWaits)
    .mockReset()
    .mockImplementation(step("skills", true));
  vi.mocked(runCycleIntake)
    .mockReset()
    .mockImplementation(async ({ mustYield }) => {
      if (await mustYield()) return null;
      steps.push("intake");
      return { outcomes: [] } as unknown as CycleIntake;
    });
  vi.mocked(runConvergenceTurn).mockReset().mockImplementation(step("convergence", settled));
  vi.mocked(runDocumentUpkeep)
    .mockReset()
    .mockImplementation(async (_context, _convergence, mustYield) => {
      if (await mustYield()) return null;
      steps.push("upkeep");
      return { status: "yielded" };
    });
  vi.mocked(runReservedFreshnessCycle)
    .mockReset()
    .mockImplementation(step("preparation", prepared));
  vi.mocked(runNonOwnerCycle)
    .mockReset()
    .mockImplementation(async ({ owner }) => {
      steps.push("non-owner");
      return { status: "waiting_owner", owner, convergence: settled, ownerTurns: null };
    });
});
afterEach(async () => {
  for (const f of fixtures.splice(0)) {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

const prepared = {
  status: "completed",
  candidateCount: 1,
  verifiedCount: 0,
  deferred: null,
  reviewDue: false,
} as DocumentFreshnessCycleResult;

async function repository() {
  const f = await fixture(true);
  fixtures.push(f);
  /** One turn: the steps it ran, in order, and how it ended. */
  const turn = async (
    options: { givesWayAfter?: string; owner?: ConvergenceOwnerVerdict } = {},
  ) => {
    steps = [];
    givesWayAfter = options.givesWayAfter ?? null;
    const { owner } = options;
    const outcome = await runAutonomousKnowledgeWorker({
      storage: f.storage,
      workerId: "resident",
      provider: "claude",
      executable: f.executable,
      admissionDirectory: f.admissionDirectory,
      mustYield: waiting,
      ...(owner === undefined ? {} : { owner: async () => owner }),
    });
    return { steps, outcome };
  };
  return { ...f, turn };
}

describe("the turn after one that never reached convergence (ADR-1053)", () => {
  it("begins with convergence, and the next one keeps its order", async () => {
    const { turn } = await repository();
    const starved = await turn({ givesWayAfter: "intake" });
    expect(starved).toMatchObject({ steps: ["skills", "intake"], outcome: { status: "busy" } });
    expect((await turn()).steps).toEqual(CONVERGENCE_FIRST);
    expect((await turn()).steps).toEqual(NORMAL);
  });

  it("begins with convergence after an earlier step failed", async () => {
    const { turn } = await repository();
    const failure = new Error("intake failed");
    vi.mocked(runCycleIntake).mockRejectedValueOnce(failure);
    await expect(turn()).rejects.toBe(failure);
    expect((await turn()).steps).toEqual(CONVERGENCE_FIRST);
  });

  it("keeps the order after a turn that gave way once convergence had begun", async () => {
    const { turn } = await repository();
    await turn({ givesWayAfter: "convergence" });
    expect((await turn()).steps).toEqual(NORMAL);
  });

  it("leaves the other steps for one turn only", async () => {
    const { turn } = await repository();
    await turn({ givesWayAfter: "skills" });
    expect((await turn({ givesWayAfter: "convergence" })).steps).toEqual(["convergence"]);
    expect((await turn()).steps).toEqual(NORMAL);
  });

  it("begins with convergence after an upgrade stopped the first step", async () => {
    const { turn } = await repository();
    vi.mocked(observeTerminalSkillsUnlessUpgradeWaits).mockResolvedValueOnce(false);
    expect(await turn()).toMatchObject({ steps: [], outcome: { status: "busy" } });
    expect((await turn()).steps).toEqual(CONVERGENCE_FIRST);
  });

  it("puts the reserved preparation off instead of dropping it", async () => {
    const { turn } = await repository();
    await turn();
    await turn({ givesWayAfter: "intake" });
    // The third turn was preparation's.
    expect((await turn()).steps).toEqual(CONVERGENCE_FIRST);
    expect((await turn()).steps).toEqual(["skills", "preparation"]);
  });

  it("keeps no schedule on a host that converges nothing", async () => {
    const { turn, root } = await repository();
    // A directory in its place makes every write of the schedule fail.
    await mkdir(resolve(root, MAINTENANCE_SCHEDULE_PATH), { recursive: true });
    const owner = { role: "waiting_owner" } as ConvergenceOwnerVerdict;
    expect((await turn({ owner })).steps).toEqual(["skills", "non-owner"]);
  });

  it("fails before its first step when the schedule cannot be written", async () => {
    const { turn, root } = await repository();
    await mkdir(resolve(root, MAINTENANCE_SCHEDULE_PATH), { recursive: true });
    await expect(turn()).rejects.toThrow();
    expect(steps).toEqual([]);
  });

  it("leaves the order as it was when another worker holds the repository", async () => {
    const { turn, root } = await repository();
    const keptOut = async () => {
      const held = await withRepositoryKnowledgeWorkerLock(root, "continuity", () => turn());
      return held.status === "processed" ? held.result : null;
    };
    expect(await keptOut()).toEqual({
      steps: ["skills"],
      outcome: {
        status: "busy",
        reason: "knowledge_worker_lock_held",
        heldBy: { pid: process.pid, work: "continuity" },
      },
    });
    expect((await turn()).steps).toEqual(NORMAL);

    await turn({ givesWayAfter: "intake" });
    expect(await keptOut()).toMatchObject({ steps: [], outcome: { status: "busy" } });
    expect((await turn()).steps).toEqual(CONVERGENCE_FIRST);
  });

  it("keeps the usual order when the schedule does not read", async () => {
    const { turn, root } = await repository();
    await turn({ givesWayAfter: "intake" });
    await writeFile(resolve(root, MAINTENANCE_SCHEDULE_PATH), "not a schedule");
    expect((await turn()).steps).toEqual(NORMAL);
  });
});

it("says when convergence was last looked at after a turn that only prepared", async () => {
  const { turn, root, storage } = await repository();
  const { projectId } = storage.manifest;
  const status = {
    ...settled,
    state: "attention_required",
    reason: "provider_not_admitted",
  } as const;
  const now = new Date("2026-12-27T02:27:00.000Z");
  await recordMaintenanceObservation({
    root,
    projectId,
    status,
    source: "worker",
    owner: null,
    now,
  });
  const before = await readMaintenanceObservation(root, projectId);
  await reserveFreshnessPreparation(root);
  await reserveFreshnessPreparation(root);
  const { steps: ran, outcome } = await turn();
  expect(ran.at(-1)).toBe("preparation");
  expect(outcome).toMatchObject({
    status: "processed",
    convergence: status,
    convergenceObservedAt: now.toISOString(),
  });
  expect(await readMaintenanceObservation(root, projectId)).toEqual(before);
  // Its work was the preparation, so the next turn keeps its order.
  expect(await turnBeginsWithConvergence(root)).toBe(false);
});

it("says that a turn only prepared, with or without an earlier observation", async () => {
  const { turn, root } = await repository();
  await reserveFreshnessPreparation(root);
  await reserveFreshnessPreparation(root);
  const { steps: ran, outcome } = await turn();
  expect(ran.at(-1)).toBe("preparation");
  expect(outcome).toMatchObject({ status: "processed", onlyPrepared: true });
  expect(outcome).not.toHaveProperty("convergenceObservedAt");

  const full = await turn();
  expect(full.steps).toEqual(NORMAL);
  expect(full.outcome).not.toHaveProperty("onlyPrepared");
});

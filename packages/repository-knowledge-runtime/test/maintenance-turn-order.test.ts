import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import type { KnowledgeConvergenceStatus } from "@lervo/repository-knowledge";
import { withRepositoryKnowledgeWorkerLock } from "@lervo/repository-knowledge-compiler";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ConvergenceOwnerVerdict } from "../src/convergence-owner-verdict.js";
import { runConvergenceTurn } from "../src/convergence-turn.js";
import { runChangeReviewStep } from "../src/change-review-step.js";
import {
  CYCLE_STEPS,
  DOCUMENT_CHECK_STEPS,
  FRESHNESS_PREPARATION_EVERY_TURNS,
  ownerTurnStep,
  STEP,
} from "../src/cycle-step-order.js";
import { runBackLinks, runFullFreshness } from "../src/document-upkeep.js";
import type { DocumentFreshnessCycleResult } from "../src/freshness-stage.js";
import { runReservedFreshnessCycle } from "../src/freshness-write-route.js";
import {
  readMaintenanceObservation,
  recordMaintenanceObservation,
} from "../src/maintenance-observation.js";
import {
  beginMaintenanceTurn,
  MAINTENANCE_SCHEDULE_PATH,
  readMaintenanceSchedule,
  type StepRecord,
} from "../src/maintenance-schedule.js";
import { documentCheckStatus, maintenanceStepsStatus } from "../src/maintenance-steps-status.js";
import { runNonOwnerCycle } from "../src/non-owner-cycle.js";
import { OWNER_TURN_STEP_FAILURES_PATH } from "../src/owner-turn-step-failures.js";
import { observeTerminalSkillsUnlessUpgradeWaits } from "../src/terminal-skill-observation.js";
import { upgradePreemptionError } from "../src/upgrade-preemption.js";
import { runAutonomousKnowledgeWorker } from "../src/worker.js";
import { fixture } from "./fixture.js";
import { makePreparationDue } from "./preparation-due.js";

// The long steps are ports here, so each case sees their order and decides where the turn ends.
// The schedule that carries the order from one turn to the next is the real one.
vi.mock("../src/convergence-turn.js", () => ({ runConvergenceTurn: vi.fn() }));
vi.mock("../src/change-review-step.js", () => ({ runChangeReviewStep: vi.fn() }));
vi.mock("../src/document-upkeep.js", () => ({ runBackLinks: vi.fn(), runFullFreshness: vi.fn() }));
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
const USUAL = ["skills", "review", "convergence", "back links", "documents"];

let steps: string[];
/** The step after which another repository waits, so the turn gives way at the next boundary. */
let givesWayAfter: string | null;
const waiting = async () =>
  givesWayAfter !== null && (givesWayAfter === "" || steps.includes(givesWayAfter));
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
  vi.mocked(runChangeReviewStep).mockReset().mockImplementation(step("review", []));
  vi.mocked(runConvergenceTurn).mockReset().mockImplementation(step("convergence", settled));
  vi.mocked(runBackLinks)
    .mockReset()
    .mockImplementation(step("back links", { status: "disabled" } as const));
  vi.mocked(runFullFreshness)
    .mockReset()
    .mockImplementation(step("documents", { status: "unchanged" } as const));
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
    options: {
      /** Empty: another repository waits and the share is spent from the start. */
      givesWayAfter?: string;
      owner?: ConvergenceOwnerVerdict;
      upgradeWaits?: boolean;
      calls?: number;
    } = {},
  ) => {
    steps = [];
    givesWayAfter = options.givesWayAfter ?? null;
    const { owner, upgradeWaits, calls } = options;
    const outcome = await runAutonomousKnowledgeWorker({
      storage: f.storage,
      workerId: "resident",
      provider: "claude",
      executable: f.executable,
      admissionDirectory: f.admissionDirectory,
      mustYield: waiting,
      ...(upgradeWaits === undefined ? {} : { yieldToUpgrade: async () => upgradeWaits }),
      ...(calls === undefined ? {} : { maximumProviderCallsPerTurn: calls }),
      ...(owner === undefined ? {} : { owner: async () => owner }),
    });
    return { steps, outcome };
  };
  return { ...f, turn };
}

describe("the order of a turn's steps", () => {
  it("begins with what the last turn did not reach, and then takes the usual order", async () => {
    const { turn } = await repository();
    const starved = await turn({ givesWayAfter: "review" });
    expect(starved).toMatchObject({ steps: ["skills", "review"], outcome: { status: "busy" } });
    expect((await turn()).steps).toEqual([
      "convergence",
      "back links",
      "documents",
      "skills",
      "review",
    ]);
    // The third turn is preparation's too.
    vi.mocked(runReservedFreshnessCycle).mockImplementationOnce(
      step("preparation", { status: "unchanged" } as const),
    );
    expect((await turn()).steps).toEqual([USUAL[0], "preparation", ...USUAL.slice(1)]);
    expect((await turn()).steps).toEqual(USUAL);
  });

  it("puts the longest wait first when several turns end early", async () => {
    const { turn } = await repository();
    await turn({ givesWayAfter: "skills" });
    expect((await turn({ givesWayAfter: "review" })).steps).toEqual(["review"]);
    expect((await turn({ givesWayAfter: "convergence" })).steps).toEqual(["convergence"]);
    // Skills and review wait too, but not for as long as the steps that no turn has reached.
    expect((await turn({ givesWayAfter: "back links" })).steps).toEqual(["back links"]);
    expect((await turn({ givesWayAfter: "documents" })).steps).toEqual(["documents"]);
    // Each waits since the turn after its own.
    expect((await turn({ givesWayAfter: "skills" })).steps).toEqual(["skills"]);
    expect((await turn({ givesWayAfter: "preparation" })).steps).toEqual(["preparation"]);
    expect((await turn({ givesWayAfter: "review" })).steps).toEqual(["review"]);
  });

  it("reaches every step within a bound of turns, whatever the steps take", async () => {
    const { turn } = await repository();
    const reached = new Set<string>();
    // The share is spent before each turn's first step, so a turn begins that one alone. The
    // reserved preparation is first due in the third turn.
    const bound = CYCLE_STEPS.length + FRESHNESS_PREPARATION_EVERY_TURNS - 1;
    for (let at = 0; at < bound; at += 1)
      for (const name of (await turn({ givesWayAfter: "" })).steps) reached.add(name);
    expect(reached).toEqual(new Set([...USUAL, "preparation"]));
  });

  it("begins none while an upgrade waits, and keeps every wait", async () => {
    const { turn } = await repository();
    expect(await turn({ upgradeWaits: true })).toMatchObject({
      steps: [],
      outcome: { status: "busy" },
    });
    expect((await turn()).steps).toEqual(USUAL);
  });

  it.each([
    ["convergence", "convergence", () => vi.mocked(runConvergenceTurn), settled],
    ["the preparation", "preparation", () => vi.mocked(runReservedFreshnessCycle), prepared],
  ] as const)(
    "lets %s end when it needs a whole turn and is cut after other steps",
    async (_step, name, port, result) => {
      const { turn } = await repository();
      const ended: number[] = [];
      let at = 0;
      port().mockImplementation(async () => {
        const first = steps.length === 0;
        steps.push(name);
        if (!first) throw upgradePreemptionError();
        ended.push(at);
        return result as never;
      });
      const cut: number[] = [];
      for (; at < 8; at += 1) {
        const { steps: ran, outcome } = await turn();
        if (outcome.status === "busy") cut.push(at);
        // The turn after a cut begins with the step that was cut.
        if (cut.includes(at - 1)) expect(ran[0]).toBe(name);
      }
      expect(cut.length).toBeGreaterThan(0);
      expect(ended).toEqual(expect.arrayContaining(cut.slice(0, -1).map((turnAt) => turnAt + 1)));
    },
  );

  it("does not begin again with a step that failed", async () => {
    const { turn } = await repository();
    const failure = new Error("review failed");
    vi.mocked(runChangeReviewStep).mockRejectedValue(failure);
    await expect(turn()).rejects.toBe(failure);
    await expect(turn()).rejects.toBe(failure);
    // The second turn reached the steps behind it before it came back to the one that fails.
    expect(steps).toEqual(["convergence", "back links", "documents", "skills"]);
  });

  it("goes on after an upgrade stopped the first step", async () => {
    const { turn } = await repository();
    vi.mocked(observeTerminalSkillsUnlessUpgradeWaits).mockResolvedValueOnce(false);
    expect(await turn()).toMatchObject({ steps: [], outcome: { status: "busy" } });
    expect((await turn()).steps).toEqual([
      "review",
      "convergence",
      "back links",
      "documents",
      "skills",
    ]);
  });

  it("keeps the reserved preparation's place when a turn does not reach it", async () => {
    const { turn, root } = await repository();
    await makePreparationDue(root);
    await turn({ givesWayAfter: "skills" });
    expect((await turn()).steps).toEqual(["preparation"]);
    // The preparation ended that turn, so the next one takes the steps it left.
    expect((await turn()).steps).toEqual([
      "review",
      "convergence",
      "back links",
      "documents",
      "skills",
    ]);
  });

  it("reserves a preparation in every third turn", async () => {
    const { turn } = await repository();
    const reserved: boolean[] = [];
    for (let at = 0; at < 9; at += 1) reserved.push((await turn()).steps.includes("preparation"));
    expect(reserved).toEqual([false, false, true, false, false, true, false, false, true]);
  });

  it("lets the preparation wait for a turn that has a call for it", async () => {
    const { turn } = await repository();
    await turn();
    await turn({ givesWayAfter: "review" });
    vi.mocked(runConvergenceTurn).mockImplementationOnce(async ({ shared }) => {
      shared.remaining = 0;
      return step("convergence", settled)();
    });
    expect((await turn({ calls: 1 })).steps).not.toContain("preparation");
    expect((await turn({ calls: 1 })).steps).toEqual(["preparation"]);
  });

  it("gives a document step after convergence what this turn found", async () => {
    const { turn } = await repository();
    await turn();
    for (const port of [runBackLinks, runFullFreshness])
      expect(vi.mocked(port).mock.lastCall?.[1]).toBe(settled);
  });

  it("gives a document step that runs before convergence what was last seen of it", async () => {
    const { turn, root, storage } = await repository();
    await turn({ givesWayAfter: "convergence" });
    const status = { ...settled, state: "attention_required" } as const;
    await recordMaintenanceObservation({
      root,
      projectId: storage.manifest.projectId,
      status,
      source: "worker",
      owner: null,
    });
    await turn({ givesWayAfter: "documents" });
    expect(steps).toEqual(["back links", "documents"]);
    for (const port of [runBackLinks, runFullFreshness])
      expect(vi.mocked(port).mock.lastCall?.[1]).toMatchObject({ state: "attention_required" });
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

  it("keeps the wait of the steps that another worker's lock kept out", async () => {
    const { turn, root } = await repository();
    const held = await withRepositoryKnowledgeWorkerLock(root, "continuity", () => turn());
    expect(held.status === "processed" ? held.result : null).toEqual({
      steps: ["skills"],
      outcome: {
        status: "busy",
        reason: "knowledge_worker_lock_held",
        heldBy: { pid: process.pid, work: "continuity" },
      },
    });
    expect((await turn()).steps).toEqual([
      "review",
      "convergence",
      "back links",
      "documents",
      "skills",
    ]);
  });

  it.each([
    ["does not read", "not a schedule"],
    [
      "is an earlier version's",
      '{"schemaVersion":1,"convergenceTurns":1,"convergenceOverdue":true}',
    ],
  ])("takes the usual order when the schedule %s", async (_what, content) => {
    const { turn, root } = await repository();
    await turn({ givesWayAfter: "review" });
    await writeFile(resolve(root, MAINTENANCE_SCHEDULE_PATH), content);
    expect((await turn()).steps).toEqual(USUAL);
  });
});

/** Leaves a schedule in which these steps wait or ran, each as given. */
const schedule = async (root: string, steps: Record<string, Partial<StepRecord>>) => {
  // A turn of no step writes the file, so its version is the one the schedule itself writes.
  await beginMaintenanceTurn(root, [], () => new Date());
  const path = resolve(root, MAINTENANCE_SCHEDULE_PATH);
  const written = JSON.parse(await readFile(path, "utf8")) as object;
  await writeFile(path, JSON.stringify({ ...written, steps }));
};
const instant = (hour: number) => new Date(Date.UTC(2026, 11, 29, hour)).toISOString();

it("says what owner-turn work could not keep when the preparation ends the turn after it", async () => {
  const { turn, root } = await repository();
  // A directory stands in the record of failed steps, so no outcome of a part can be kept.
  const records = resolve(root, OWNER_TURN_STEP_FAILURES_PATH);
  await mkdir(resolve(records, "in-the-way"), { recursive: true });
  await schedule(root, {
    [ownerTurnStep("instruction_capture")]: { waitingSince: instant(1) },
    [STEP.freshnessPreparation]: {
      waitingSince: instant(2),
      turnsSince: FRESHNESS_PREPARATION_EVERY_TURNS,
    },
  });
  const { steps: ran, outcome } = await turn();
  expect(ran).toEqual(["preparation"]);
  expect(outcome).toMatchObject({
    status: "processed",
    onlyPrepared: true,
    ownerTurnsUnkept: { instruction_capture: expect.any(String) },
  });
  expect(outcome).not.toHaveProperty("ownerTurns");
});

describe("what status says of a turn's steps", () => {
  it("takes the later run and the longer wait of the two document steps", async () => {
    const { root } = await repository();
    const [preparation, full] = DOCUMENT_CHECK_STEPS;
    for (const [first, second] of [
      [preparation, full],
      [full, preparation],
    ] as const) {
      await schedule(root, {
        [first]: { lastRanAt: instant(5), waitingSince: instant(7) },
        [second]: { lastRanAt: instant(3), waitingSince: instant(9) },
      });
      expect(await documentCheckStatus(root)).toEqual({
        status: "read",
        lastRanAt: instant(5),
        waitingSince: instant(7),
      });
    }
  });

  it("names the last run and the longest wait of the document check", async () => {
    const { turn, root } = await repository();
    expect(await documentCheckStatus(root)).toEqual({ status: "not_recorded" });
    await turn();
    const ran = await documentCheckStatus(root);
    expect(ran).toEqual({ status: "read", lastRanAt: expect.any(String), waitingSince: null });
    await turn({ givesWayAfter: "review" });
    const waits = await documentCheckStatus(root);
    expect(waits).toEqual({ ...ran, waitingSince: expect.any(String) });
    // A second turn that does not reach it leaves the time since which it waits.
    await turn({ givesWayAfter: "convergence" });
    expect(await documentCheckStatus(root)).toEqual(waits);
  });

  it("lists every step in its usual order, and says when the record does not read", async () => {
    const { turn, root } = await repository();
    await turn({ givesWayAfter: "skills" });
    const status = await maintenanceStepsStatus(root);
    const listed = status.status === "read" ? status.steps : [];
    expect(listed.map(({ step }) => step)).toEqual(CYCLE_STEPS.map(({ name }) => name));
    expect(listed[0]).toMatchObject({ lastRanAt: expect.any(String), waitingSince: null });
    expect(listed.at(-1)).toMatchObject({ lastRanAt: null, waitingSince: expect.any(String) });
    await writeFile(resolve(root, MAINTENANCE_SCHEDULE_PATH), "not a schedule");
    expect(await maintenanceStepsStatus(root)).toEqual({ status: "unreadable" });
    expect(await documentCheckStatus(root)).toEqual({ status: "unreadable" });
  });
});

describe("what the schedule says of a step", () => {
  const recordOf = async (root: string, name: string) => {
    const reading = await readMaintenanceSchedule(root);
    return reading.status === "read" ? reading.steps.get(name) : reading.status;
  };

  it("says when it last ran, and since when it waits", async () => {
    const { turn, root } = await repository();
    expect(await recordOf(root, "freshness")).toBe("absent");
    await turn();
    const first = await recordOf(root, "freshness");
    expect(first).toEqual({ waitingSince: null, lastRanAt: expect.any(String), turnsSince: 0 });
    await turn({ givesWayAfter: "review" });
    expect(await recordOf(root, "freshness")).toMatchObject({
      waitingSince: expect.any(String),
      lastRanAt: (first as { lastRanAt: string }).lastRanAt,
    });
  });

  it("does not say that a step ran when it could not look, or when it failed", async () => {
    const { turn, root } = await repository();
    vi.mocked(runFullFreshness).mockResolvedValueOnce({ status: "yielded" });
    await turn();
    expect(await recordOf(root, "freshness")).toMatchObject({
      waitingSince: null,
      lastRanAt: null,
    });
    vi.mocked(runFullFreshness).mockRejectedValueOnce(new Error("no documents"));
    await expect(turn()).rejects.toThrow("no documents");
    expect(await recordOf(root, "freshness")).toMatchObject({
      waitingSince: null,
      lastRanAt: null,
    });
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
  await makePreparationDue(root);
  const { steps: ran, outcome } = await turn();
  expect(ran.at(-1)).toBe("preparation");
  expect(outcome).toMatchObject({
    status: "processed",
    convergence: status,
    convergenceObservedAt: now.toISOString(),
  });
  expect(await readMaintenanceObservation(root, projectId)).toEqual(before);
});

it("says that a turn only prepared, with or without an earlier observation", async () => {
  const { turn, root } = await repository();
  await makePreparationDue(root);
  const { steps: ran, outcome } = await turn();
  expect(ran.at(-1)).toBe("preparation");
  expect(outcome).toMatchObject({ status: "processed", onlyPrepared: true });
  expect(outcome).not.toHaveProperty("convergenceObservedAt");

  const full = await turn();
  expect(full.steps).toEqual(["review", "convergence", "back links", "documents", "skills"]);
  expect(full.outcome).not.toHaveProperty("onlyPrepared");
});

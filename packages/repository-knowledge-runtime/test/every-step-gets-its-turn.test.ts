import { rm } from "node:fs/promises";

import type { KnowledgeConvergenceStatus } from "@lervo/repository-knowledge";
import { expect, it, onTestFinished, vi } from "vitest";

import { runAutonomousKnowledgeWorker } from "../src/worker.js";
import { fixture } from "./fixture.js";

// A busy Mac and another repository that always waits: each of the long steps spends the turn's
// whole share. Only what those steps do is replaced, so the scene does not depend on how the
// worker orders them.
const scene = vi.hoisted(() => ({ ran: [] as string[], spent: false }));
const spends = vi.hoisted(() => (step: string) => {
  scene.ran.push(step);
  scene.spent = true;
});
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
vi.mock("../src/terminal-skill-observation.js", () => ({
  observeTerminalSkillsUnlessUpgradeWaits: async () => {
    spends("terminal_skills");
    return true;
  },
}));
vi.mock("../src/instruction-capture-stage.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  runInstructionCaptureCycle: async () => {
    spends("instruction_capture");
    return { status: "idle" };
  },
}));
vi.mock("../src/convergence-turn.js", () => ({
  runConvergenceTurn: async () => {
    spends("convergence");
    return settled;
  },
}));
vi.mock("../src/agent-memory-cycle.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  runAgentMemoryCycle: async () => {
    scene.ran.push("agent_memory");
    return { status: "idle" };
  },
}));
vi.mock("../src/freshness-write-route.js", () => {
  const unchanged = (step: string) => async () => {
    spends(step);
    return { status: "unchanged" };
  };
  return {
    runReservedFreshnessCycle: unchanged("freshness_prepare"),
    runDocumentFreshnessCycleByWriteRoute: unchanged("freshness"),
  };
});

/** The turns of the scene, and the most of them one step may wait before it runs. */
const TURNS = 24;
const LONGEST_WAIT_IN_TURNS = 7;

it(
  "reaches the documents and agents' memory though every long step spends its turn",
  { timeout: 120_000 },
  async () => {
    const f = await fixture(true);
    onTestFinished(async () => {
      await f.storage.close();
      await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    });
    const turns: string[][] = [];
    for (let turn = 0; turn < TURNS; turn += 1) {
      scene.ran = [];
      scene.spent = false;
      await runAutonomousKnowledgeWorker({
        storage: f.storage,
        workerId: "resident",
        provider: "claude",
        executable: f.executable,
        admissionDirectory: f.admissionDirectory,
        mustYield: async () => scene.spent,
      });
      turns.push(scene.ran);
    }
    const longestWait = (step: string) => {
      const at = turns.flatMap((ran, turn) => (ran.includes(step) ? [turn] : []));
      const ends = [-1, ...at, TURNS];
      return Math.max(...ends.slice(1).map((turn, index) => turn - ends[index]!));
    };
    const steps = [
      "terminal_skills",
      "instruction_capture",
      "agent_memory",
      "convergence",
      "freshness_prepare",
      "freshness",
    ];
    const waits = Object.fromEntries(steps.map((step) => [step, longestWait(step)]));
    console.info(JSON.stringify(waits));
    for (const step of steps)
      expect(waits[step], `${step}: ${JSON.stringify(turns)}`).toBeLessThanOrEqual(
        LONGEST_WAIT_IN_TURNS,
      );
  },
);

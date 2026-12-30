import { readFile, rm } from "node:fs/promises";

import { afterEach, expect, it, vi } from "vitest";

import { CONVERGENCE_STAGE_WORK_MILLISECONDS } from "../src/convergence-stage-turn.js";
import { OWNER_TURN_PARTS } from "../src/cycle-step-order.js";
import { ownerTurnWork } from "../src/owner-turn-capture-work.js";
import { runAutonomousKnowledgeWorker } from "../src/worker.js";
import { fixture } from "./fixture.js";

vi.mock("../src/owner-turn-capture-work.js", () => ({ ownerTurnWork: vi.fn() }));
type OwnerTurnInput = Parameters<typeof ownerTurnWork>[0];
/** Makes the first part of the owner-turn work of every turn do this, and the others nothing. */
const ownerTurnsDo = (work: (input: OwnerTurnInput) => void) =>
  vi.mocked(ownerTurnWork).mockImplementation((input) => ({
    parts: Object.fromEntries(
      OWNER_TURN_PARTS.map((part, at) => [
        part,
        async () => {
          if (at === 0) work(input);
          return true;
        },
      ]),
    ) as ReturnType<typeof ownerTurnWork>["parts"],
    result: () => null,
  }));

const fixtures: Awaited<ReturnType<typeof fixture>>[] = [];
afterEach(async () => {
  for (const f of fixtures.splice(0)) {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true });
  }
});

// An agent memory check spent the one call of 13 consecutive cycles on 2026-12-22, and the queued
// convergence stage was claimed in none of them (pli_1d310a0f).
it.each([
  ["while a foreground turn runs", true],
  ["on a quiet host", false],
] as const)(
  "reaches currency %s although owner-turn work spends its call in every turn (ADR-0881)",
  { timeout: 180_000 },
  async (_when, live) => {
    const f = await fixture(true);
    fixtures.push(f);
    const offered: (number | undefined)[] = [];
    ownerTurnsDo((input) => {
      offered.push(input.providerQuantum?.remaining);
      if (input.providerQuantum !== undefined) input.providerQuantum.remaining = 0;
    });
    const calls = async () =>
      (await readFile(f.log, "utf8").catch(() => "")).trim().split("\n").filter(Boolean).length;
    const callsPerTurn: number[] = [];
    let result;
    for (let turn = 0; turn < 32; turn++) {
      const before = await calls();
      result = await runAutonomousKnowledgeWorker({
        storage: f.storage,
        workerId: `own-call-${turn}`,
        provider: "claude",
        executable: f.executable,
        admissionDirectory: f.admissionDirectory,
        maximumProviderCallsPerTurn: 1,
        liveWorkPending: async () => live,
      });
      callsPerTurn.push((await calls()) - before);
      if (
        result.status === "processed" &&
        result.convergence.state === "idle" &&
        result.convergence.lastVerifiedCurrency !== null
      )
        break;
    }
    expect(result).toMatchObject({
      status: "processed",
      convergence: { state: "idle", outstanding: 0, lastVerifiedCurrency: expect.any(Object) },
    });
    // Each side keeps its bound: one call offered to owner-turn work, at most one to the rest.
    expect(new Set(offered)).toEqual(new Set([1]));
    expect(Math.max(...callsPerTurn)).toBe(1);
  },
);

// Discovery alone took 110 seconds in the turns of 2026-12-22, so each ran one stage (pli_1d310a0f).
it(
  "runs several stages in one turn although the work before them spends their budget (ADR-0893)",
  { timeout: 180_000 },
  async () => {
    const f = await fixture(true);
    fixtures.push(f);
    const realNow = Date.now.bind(Date);
    let earlierWork = 0;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => realNow() + earlierWork);
    ownerTurnsDo(() => {
      earlierWork += CONVERGENCE_STAGE_WORK_MILLISECONDS;
    });
    const settledStages = () =>
      f.storage.events
        .list({ limit: 1_000 })
        .filter(
          (event) =>
            event.type === "repository.knowledge.stage.recorded" &&
            event.payload.state !== "queued",
        ).length;
    const stagesPerTurn: number[] = [];
    try {
      for (let turn = 0; turn < 32; turn++) {
        const before = settledStages();
        const result = await runAutonomousKnowledgeWorker({
          storage: f.storage,
          workerId: `stage-clock-${turn}`,
          provider: "claude",
          executable: f.executable,
          admissionDirectory: f.admissionDirectory,
          maximumProviderCallsPerTurn: 1,
          liveWorkPending: async () => false,
        });
        stagesPerTurn.push(settledStages() - before);
        if (result.status === "processed" && result.convergence.state === "idle") break;
      }
    } finally {
      clock.mockRestore();
    }
    expect(Math.max(...stagesPerTurn)).toBeGreaterThan(1);
  },
);

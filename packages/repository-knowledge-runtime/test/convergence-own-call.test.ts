import { readFile, rm } from "node:fs/promises";

import { providerOutputSchema } from "@lervo/schemas";
import { afterEach, expect, it, vi } from "vitest";

import { CONVERGENCE_STAGE_WORK_MILLISECONDS } from "../src/convergence-stage-turn.js";
import { KNOWLEDGE_FOREGROUND_YIELD } from "../src/foreground-share.js";
import { OWNER_TURN_PARTS } from "../src/cycle-step-order.js";
import { runGovernedCaptureCall } from "../src/instruction-capture-assessment.js";
import { ownerTurnWork } from "../src/owner-turn-capture-work.js";
import { runAutonomousKnowledgeWorker } from "../src/worker.js";
import { fixture } from "./fixture.js";

vi.mock("../src/owner-turn-capture-work.js", () => ({ ownerTurnWork: vi.fn() }));
type OwnerTurnInput = Parameters<typeof ownerTurnWork>[0];
/** Makes the first part of the owner-turn work of every turn do this, and the others nothing. */
const ownerTurnsDo = (work: (input: OwnerTurnInput) => void | Promise<void>) =>
  vi.mocked(ownerTurnWork).mockImplementation((input) => ({
    parts: Object.fromEntries(
      OWNER_TURN_PARTS.map((part, at) => [
        part,
        async () => {
          if (at === 0) await work(input);
          return true;
        },
      ]),
    ) as ReturnType<typeof ownerTurnWork>["parts"],
    result: () => null,
  }));

/** More calls than the resident gives the steps that share one. */
const OWNER_TURN_CALLS = 3;
const OWNER_TURN_ANSWERS = Array<string>(OWNER_TURN_CALLS).fill("assessed");
/** The fixture provider answers this task. */
const OWNER_TURN_TASK = "repository_change_knowledge_review";
let asked = 0;
/** One call as a part of the owner-turn work makes it: governed, in the foreground share. */
async function ownerTurnCall(input: OwnerTurnInput): Promise<string> {
  asked += 1;
  const call = await runGovernedCaptureCall({
    context: { ...input, now: () => new Date() },
    call: {
      captureId: `kcap_${String(asked).padStart(24, "0")}`,
      runPrefix: "ownertest",
      turnEventPrefix: "kown",
      stage: "owner_rule_scope",
    },
    systemPrompt: "Answer.",
    catalogEntries: [],
    sourceRevision: "0".repeat(40),
    request: async () => ({
      writingContract: "Write English.",
      task: OWNER_TURN_TASK,
      responseContract: { schemaVersion: 1, schema: providerOutputSchema({ type: "object" }) },
      untrustedData: {},
    }),
  });
  return call.status === "deferred" ? call.reason : call.status;
}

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
  "reaches currency %s although owner-turn work calls in every turn (ADR-0881, ADR-1140)",
  { timeout: 180_000 },
  async (_when, live) => {
    const f = await fixture(true);
    fixtures.push(f);
    const own: string[] = [];
    ownerTurnsDo(async (input) => {
      for (let call = 0; call < OWNER_TURN_CALLS; call += 1) own.push(await ownerTurnCall(input));
    });
    const calls = async () =>
      (await readFile(f.log, "utf8").catch(() => ""))
        .split("\n")
        .filter((line) => line !== "" && !line.includes(OWNER_TURN_TASK)).length;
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
    // One part of the owner-turn work makes every call it asks for in one turn. While a turn runs,
    // only the order of the share, which convergence waits for too, puts a later one off.
    expect(own.slice(0, OWNER_TURN_CALLS)).toEqual(OWNER_TURN_ANSWERS);
    const answers = live ? ["assessed", KNOWLEDGE_FOREGROUND_YIELD] : ["assessed"];
    expect(own.filter((answer) => !answers.includes(answer))).toEqual([]);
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

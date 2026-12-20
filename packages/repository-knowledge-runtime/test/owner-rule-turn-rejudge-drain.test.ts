import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, expect, it, vi } from "vitest";

import type { InstructionCaptureContext } from "../src/instruction-capture-assessment.js";
import type {
  OwnerRuleTurnHold,
  OwnerRuleTurnResidentAsk,
} from "../src/owner-rule-turn-rejudge-cycle.js";
import {
  drainOwnerRuleTurnRejudges,
  TURN_REJUDGE_DRAIN_MILLISECONDS,
  TURN_REJUDGE_RETRY_MILLISECONDS,
} from "../src/owner-rule-turn-rejudge-drain.js";
import { readTurnJudgments, writeTurnJudgments } from "../src/owner-rule-turn-judgments.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

const start = new Date("2026-12-06T12:00:00.000Z");
const rules = async () => [
  { ruleId: "rule_a", contentHash: "sha256:a", text: "Owner rule rule_a:\n# Korean\n\nKorean." },
];

/** Three turns a team's `Stop`s left unchecked while another turn runs, and a clock to move. */
async function backlog() {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-turn-drain-"));
  roots.push(root);
  const path = resolve(root, "session.jsonl");
  const line = JSON.stringify({
    type: "assistant",
    message: { id: "m1", model: "m", content: [{ type: "text", text: "Done." }] },
  });
  await writeFile(path, `${line}\n`);
  const end = (await readFile(path)).length;
  await writeTurnJudgments(
    root,
    ["t1", "t2", "t3"].map((turnKey, index) => ({
      turnKey,
      at: new Date(start.getTime() + index).toISOString(),
      updatedAt: start.toISOString(),
      agentId: null,
      sessionDigest: "s",
      turnDigest: `d${index}`,
      provider: "claude" as const,
      judge: null,
      status: "unchecked" as const,
      reason: "timeout",
      rules: [],
      violations: [],
      transcript: { path, start: 0, end },
    })),
    { now: start, waitMs: 1_000 },
  );
  const clock = { now: start.getTime() };
  const context: InstructionCaptureContext = {
    storage: { paths: { repositoryRoot: root } } as InstructionCaptureContext["storage"],
    provider: "claude",
    signal: new AbortController().signal,
    liveWorkPending: async () => true,
    now: () => new Date(clock.now),
  };
  const statuses = async () =>
    (await readTurnJudgments(root, new Date(clock.now))).map((entry) => entry.status);
  return { context, clock, statuses };
}

/** A judge that finds every rule kept, held back first for each hold given. */
function judge(holds: OwnerRuleTurnHold[] = []): OwnerRuleTurnResidentAsk {
  return vi.fn<OwnerRuleTurnResidentAsk>(async () => {
    const hold = holds.shift();
    if (hold !== undefined) return { status: "deferred", hold };
    return {
      status: "answered",
      value: { schemaVersion: 1, kept: [0], notJudgeable: [], violated: [] },
    };
  });
}

it("judges every unchecked turn in one cycle while a turn runs, not one per cycle (ADR-0773)", async () => {
  const { context, statuses } = await backlog();
  const wait = vi.fn(async () => {});
  const result = await drainOwnerRuleTurnRejudges(context, { ask: judge(), rules, wait });
  expect(result).toEqual({ status: "idle", judgedTurns: 3, heldBack: 0, unreadable: 0 });
  expect(await statuses()).toEqual(["judged", "judged", "judged"]);
  expect(wait).not.toHaveBeenCalled();
});

it("judges the turns after one whose words cannot be read, in the same cycle (ADR-0852)", async () => {
  const { context, clock, statuses } = await backlog();
  const root = context.storage.paths.repositoryRoot;
  const [t1] = await readTurnJudgments(root, new Date(clock.now));
  const gone = { path: resolve(root, "gone.jsonl"), start: 0, end: 10 };
  await writeTurnJudgments(root, [{ ...t1!, transcript: gone }], { now: start, waitMs: 1_000 });
  const ask = judge();
  const drain = () => drainOwnerRuleTurnRejudges(context, { ask, rules, wait: vi.fn() });
  // One attempt per cycle: the drain does not take the same turn again once it found it unreadable.
  expect(await drain()).toEqual({ status: "idle", judgedTurns: 2, heldBack: 0, unreadable: 1 });
  expect(ask).toHaveBeenCalledTimes(2);
  expect(await statuses()).toEqual(["unchecked", "judged", "judged"]);
  const attempts = async () =>
    (await readTurnJudgments(root, new Date(clock.now))).find((entry) => entry.turnKey === "t1");
  expect(await attempts()).toMatchObject({
    reason: "transcript_unreadable",
    residentAttempts: 1,
  });
  // The next cycle spends the second attempt, and after it the turn is not tried again.
  expect(await drain()).toEqual({ status: "idle", judgedTurns: 0, heldBack: 0, unreadable: 1 });
  expect(await attempts()).toMatchObject({ residentAttempts: 2 });
  expect(await drain()).toEqual({ status: "idle", judgedTurns: 0, heldBack: 0, unreadable: 0 });
});

// A process run as root reads a file whatever its mode, so the failure cannot be made there.
it.skipIf(process.getuid?.() === 0)(
  "judges in a later cycle a turn whose read failed in a way that passed (ADR-0852)",
  async () => {
    const { context, clock, statuses } = await backlog();
    const root = context.storage.paths.repositoryRoot;
    const [t1] = await readTurnJudgments(root, new Date(clock.now));
    const denied = { ...t1!.transcript!, path: resolve(root, "denied.jsonl") };
    await writeFile(denied.path, await readFile(t1!.transcript!.path));
    await writeTurnJudgments(root, [{ ...t1!, transcript: denied }], { now: start, waitMs: 1_000 });
    await chmod(denied.path, 0o000);
    const ask = judge();
    const drain = () => drainOwnerRuleTurnRejudges(context, { ask, rules, wait: vi.fn() });
    expect(await drain()).toEqual({ status: "idle", judgedTurns: 2, heldBack: 0, unreadable: 1 });
    expect(
      (await readTurnJudgments(root, new Date(clock.now))).find((entry) => entry.turnKey === "t1"),
    ).toMatchObject({
      status: "unchecked",
      reason: "transcript_read_failed",
      residentAttempts: 1,
    });
    await chmod(denied.path, 0o600);
    clock.now += 10 * 60_000;
    expect(await drain()).toEqual({ status: "idle", judgedTurns: 1, heldBack: 0, unreadable: 0 });
    expect(await statuses()).toEqual(["judged", "judged", "judged"]);
  },
);

it("asks again after a wait when another call holds the slot", async () => {
  const { context, clock, statuses } = await backlog();
  const wait = vi.fn(async (milliseconds: number) => {
    clock.now += milliseconds;
  });
  const ask = judge(["knowledge_foreground_yield", "knowledge_capacity_unavailable"]);
  const result = await drainOwnerRuleTurnRejudges(context, { ask, rules, wait });
  expect(result).toEqual({ status: "idle", judgedTurns: 3, heldBack: 2, unreadable: 0 });
  expect(wait).toHaveBeenCalledTimes(2);
  expect(wait).toHaveBeenCalledWith(TURN_REJUDGE_RETRY_MILLISECONDS, context.signal);
  expect(await statuses()).toEqual(["judged", "judged", "judged"]);
});

it("ends the cycle's judgment on a hold that does not pass, and names it", async () => {
  const { context, statuses } = await backlog();
  const wait = vi.fn(async () => {});
  const ask = judge(["knowledge_provider_paused"]);
  const result = await drainOwnerRuleTurnRejudges(context, { ask, rules, wait });
  expect(result).toEqual({
    status: "deferred",
    turnKey: "t1",
    hold: "knowledge_provider_paused",
    judgedTurns: 0,
    heldBack: 1,
    unreadable: 0,
  });
  expect(ask).toHaveBeenCalledTimes(1);
  expect(wait).not.toHaveBeenCalled();
  expect(await statuses()).toEqual(["unchecked", "unchecked", "unchecked"]);
});

it("leaves the rest for the next cycle once its time is spent", async () => {
  const { context, clock, statuses } = await backlog();
  const answer = judge();
  const ask: OwnerRuleTurnResidentAsk = async (entry, call) => {
    clock.now += TURN_REJUDGE_DRAIN_MILLISECONDS / 2;
    return answer(entry, call);
  };
  const result = await drainOwnerRuleTurnRejudges(context, { ask, rules });
  expect(result).toEqual({
    status: "judged",
    turnKey: "t2",
    judgedTurns: 2,
    heldBack: 0,
    unreadable: 0,
  });
  expect(await statuses()).toEqual(["judged", "judged", "unchecked"]);
});

it("stops waiting for a held slot once its time would be spent", async () => {
  const { context } = await backlog();
  // The drain reads its start first; every later read is ten seconds before its end.
  let reads = 0;
  const late = start.getTime() + TURN_REJUDGE_DRAIN_MILLISECONDS - 10_000;
  const wait = vi.fn(async () => {});
  const result = await drainOwnerRuleTurnRejudges(
    { ...context, now: () => new Date(reads++ === 0 ? start.getTime() : late) },
    { ask: judge(["knowledge_foreground_yield"]), rules, wait },
  );
  expect(result).toMatchObject({ status: "deferred", hold: "knowledge_foreground_yield" });
  expect(wait).not.toHaveBeenCalled();
});

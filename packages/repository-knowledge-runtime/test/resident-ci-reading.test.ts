import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { expect, it, vi } from "vitest";

import { CheckForgeError } from "../src/check-forge-error.js";
import {
  ownerRuleCiReadingDueAt,
  runOwnerRuleCiReading,
  type OwnerRuleCiReadingOutcome,
} from "../src/owner-rule-ci-reading.js";
import { recordOwnerRuleCiResults } from "../src/owner-rule-ci-results.js";
import type { ReportedRule } from "../src/owner-rule-day-report.js";
import { residentCiReading } from "../src/resident-ci-reading.js";

const START = 1_000_000;
const DELAY = 45_000;

function resident(outcomes: (OwnerRuleCiReadingOutcome | Error)[], dueAt = START) {
  const clock = { now: START, held: false, stopped: false };
  const deadlines: number[] = [];
  const failures: string[] = [];
  const onSettled = vi.fn();
  const read = vi.fn(async () => {
    const next = outcomes.shift();
    if (next === undefined) throw new Error("no outcome left");
    if (next instanceof Error) throw next;
    return next;
  });
  const reading = residentCiReading({
    read,
    dueAt: async () => dueAt,
    held: async () => clock.held,
    setDeadline: (at) => void deadlines.push(at),
    onSettled,
    onFailure: (error) => void failures.push(String(error)),
    stopped: () => clock.stopped,
    now: () => clock.now,
    startDelay: () => DELAY,
  });
  return { clock, deadlines, failures, onSettled, read, reading };
}

const failed: OwnerRuleCiReadingOutcome = {
  status: "failed",
  code: "forge_unanswered",
  failures: 1,
  by: START + 10_000_000,
};

it("wakes the cycle whose report waits when a reading ends, and else waits for the next day", async () => {
  const r = resident([
    { status: "settled", asked: 3, stored: 2 },
    { status: "not_due", at: START + 500_000 },
  ]);
  await r.reading.run();
  expect(r.onSettled).toHaveBeenCalledTimes(1);
  // The cycle it woke arms what follows it.
  expect(r.deadlines).toEqual([]);
  await r.reading.run();
  expect(r.onSettled).toHaveBeenCalledTimes(1);
  expect(r.deadlines).toEqual([START + 500_000]);
});

it("reports a failure with its code and tries again later each time, whatever a cycle arms", async () => {
  const r = resident([
    failed,
    failed,
    new Error("disk"),
    { status: "settled", asked: 1, stored: 0 },
  ]);
  await r.reading.run();
  await r.reading.run();
  expect(r.failures[0]).toMatch(/forge_unanswered: /u);
  expect(r.deadlines).toEqual([START + 60_000, START + 120_000]);
  // A cycle that ends meanwhile does not bring the next try forward.
  await r.reading.arm();
  expect(r.deadlines.at(-1)).toBe(START + 120_000);
  await r.reading.run();
  expect(r.failures).toHaveLength(3);
  r.clock.now = START + 3_600_000;
  await r.reading.run();
  await r.reading.arm();
  expect(r.deadlines.at(-1)).toBe(r.clock.now + DELAY);
});

it("arms a due reading after the start delay and a later one at its moment", async () => {
  const due = resident([]);
  await due.reading.arm();
  expect(due.deadlines).toEqual([START + DELAY]);
  const later = resident([], START + 900_000);
  await later.reading.arm();
  expect(later.deadlines).toEqual([START + 900_000]);
});

it("runs one reading at a time, and nothing for a held or stopped resident", async () => {
  const r = resident([{ status: "stopped" }]);
  let release = () => undefined as void;
  r.read.mockImplementationOnce(
    () => new Promise((resolve) => (release = () => resolve({ status: "stopped" }))),
  );
  const first = r.reading.run();
  expect(r.reading.run()).toBe(first);
  await new Promise((resolve) => setImmediate(resolve));
  await r.reading.arm();
  expect(r.deadlines).toEqual([]);
  let settled = false;
  void r.reading.settled().then(() => (settled = true));
  await new Promise((resolve) => setImmediate(resolve));
  expect(settled).toBe(false);
  release();
  await first;
  expect(r.read).toHaveBeenCalledTimes(1);

  r.clock.held = true;
  await r.reading.run();
  expect(r.read).toHaveBeenCalledTimes(1);
  r.clock.held = false;
  r.clock.stopped = true;
  await r.reading.run();
  await r.reading.arm();
  expect(r.deadlines).toEqual([]);
  expect(r.failures).toEqual([]);
});

it("wakes the cycle by itself when the report stops waiting, on a day with nothing else to do", async () => {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-ci-reading-end-"));
  const day = "2026-12-06";
  const end = Date.parse("2026-12-07T23:00:00.000Z");
  const check = ".github/workflows/quality.yml#lint";
  const rules = [
    { ruleId: "rule_lint", status: "active", enforcement: { points: [{ point: "ci", check }] } },
  ] as unknown as ReportedRule[];
  const ciChecks = async () => [{ check, name: "lint" }];
  // Every reading reads one more run and then fails, so the tries never add up to giving up.
  let runs = 0;
  const forge = {
    runs: async () =>
      Array.from({ length: runs + 2 }, (_, id) => ({ id, attempt: 1, completed: true })),
    jobs: async (id: number) => {
      if (id > runs) throw new CheckForgeError("forge_unanswered");
      return [];
    },
  };
  let now = Date.parse("2026-12-07T21:30:00.000Z");
  let deadline: number | null = null;
  const woken: number[] = [];
  const reading = residentCiReading({
    read: () => {
      runs += 1;
      return runOwnerRuleCiReading({
        root,
        now: () => now,
        stopped: () => false,
        rules: async () => ({ rules, unreadable: [] }),
        ciChecks,
        forge,
      });
    },
    dueAt: (at) => ownerRuleCiReadingDueAt(root, at),
    held: async () => false,
    setDeadline: (at) => (deadline = at),
    onSettled: () => void woken.push(now),
    onFailure: () => undefined,
    stopped: () => false,
    now: () => now,
    startDelay: () => 0,
  });
  try {
    // Only the reading's own deadlines move the clock.
    await reading.arm();
    for (let turns = 0; turns < 20 && deadline !== null; turns += 1) {
      now = deadline;
      deadline = null;
      await reading.run();
    }
    expect(woken).toEqual([end]);
    expect(
      await recordOwnerRuleCiResults({ root, day, now: new Date(end), rules, ciChecks }),
    ).toMatchObject({
      status: "unreadable",
      reason: expect.stringContaining("forge_unanswered") as string,
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

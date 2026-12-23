import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

import { KNOWLEDGE_FOREGROUND_YIELD } from "../src/foreground-share.js";
import {
  FOREGROUND_SHARE_WAIT_MS,
  type ForegroundShareClass,
} from "../src/foreground-share-fairness.js";
import { acquireKnowledgeProviderAdmission } from "../src/provider-admission.js";
import { admissionWaitHolds, convergenceStageAdmitted } from "../src/stage-admission-wait.js";

const start = Date.parse("2026-12-07T09:00:00.000Z");

/** Asks for admission while a foreground turn runs and holds it, or returns the refusal code. */
async function hold(
  directory: string,
  shareClass: ForegroundShareClass,
  time: number,
  live = true,
  repositoryRoot = `/repo/${shareClass}`,
) {
  try {
    return await acquireKnowledgeProviderAdmission({
      repositoryRoot,
      provider: "claude",
      shareClass,
      liveWorkPending: async () => live,
      directory,
      now: () => new Date(time),
    });
  } catch (error) {
    return (error as { code?: string }).code ?? String(error);
  }
}

/** A call admitted and held while a foreground turn runs; fails the test when refused. */
async function running(directory: string, shareClass: ForegroundShareClass, time: number) {
  const call = await hold(directory, shareClass, time);
  if (call === null || typeof call === "string") throw new Error(String(call));
  return call;
}

/** One host's admission while a foreground turn runs the whole time; each call ends at once. */
async function host(directory?: string) {
  const at = directory ?? (await mkdtemp(join(tmpdir(), "lervo-share-fairness-")));
  return async (shareClass: ForegroundShareClass, time: number): Promise<"granted" | string> => {
    const call = await hold(at, shareClass, time);
    if (call === null) return "none";
    if (typeof call === "string") return call;
    await call.release();
    return "granted";
  };
}

it("admits the next call as soon as the last one ends while a turn runs (ADR-0810)", async () => {
  const ask = await host();
  expect(await ask("owner_turns", start)).toBe("granted");
  expect(await ask("owner_turns", start + 1)).toBe("granted");
  expect(await ask("convergence", start + 2)).toBe("granted");
  expect(await ask("maintenance", start + 3)).toBe("granted");
});

it("gives an open share to the class a running call refused, then back (ADR-0755)", async () => {
  const directory = await mkdtemp(join(tmpdir(), "lervo-share-fairness-"));
  const ask = await host(directory);
  const owner = await running(directory, "owner_turns", start);
  // Convergence asks while owner-turn work holds the share; its refusal keeps it waiting.
  expect(await ask("convergence", start + 1_000)).toBe(KNOWLEDGE_FOREGROUND_YIELD);
  await owner.release();
  // Owner-turn work asks first in the next worker turn, but the open share goes to convergence.
  expect(await ask("owner_turns", start + 2_000)).toBe(KNOWLEDGE_FOREGROUND_YIELD);
  const convergence = await running(directory, "convergence", start + 2_001);
  expect(await ask("owner_turns", start + 3_000)).toBe(KNOWLEDGE_FOREGROUND_YIELD);
  await convergence.release();
  // Owner-turn work waited since, so the next open share is its own again.
  expect(await ask("convergence", start + 4_000)).toBe(KNOWLEDGE_FOREGROUND_YIELD);
  expect(await ask("owner_turns", start + 4_001)).toBe("granted");
});

it("stops holding an open share for a class once its refusal is older than the wait", async () => {
  const directory = await mkdtemp(join(tmpdir(), "lervo-share-fairness-"));
  const ask = await host(directory);
  const owner = await running(directory, "owner_turns", start);
  const refused = start + 60_000;
  expect(await ask("convergence", refused)).toBe(KNOWLEDGE_FOREGROUND_YIELD);
  await owner.release();
  expect(await ask("owner_turns", refused + FOREGROUND_SHARE_WAIT_MS)).toBe(
    KNOWLEDGE_FOREGROUND_YIELD,
  );
  // Convergence's queue emptied: it stopped asking, so it holds nothing.
  expect(await ask("owner_turns", refused + FOREGROUND_SHARE_WAIT_MS + 1)).toBe("granted");
});

it("replays the Mac's 2026-12-09 stall: an old maintenance refusal no longer starves convergence", async () => {
  const directory = await mkdtemp(join(tmpdir(), "lervo-share-fairness-"));
  const ask = await host(directory);
  const at = (time: string) => Date.parse(`2026-12-09T${time}Z`);
  // Maintenance last held the share five hours before; convergence held it at 01:12.
  expect(await ask("maintenance", at("20:00:00") - 86_400_000)).toBe("granted");
  expect(await ask("convergence", at("01:12:00"))).toBe("granted");
  // Owner-turn work held the share when maintenance asked once at 01:18:21 and stopped asking.
  const owner = await running(directory, "owner_turns", at("01:18:00"));
  expect(await ask("maintenance", at("01:18:21"))).toBe(KNOWLEDGE_FOREGROUND_YIELD);
  await owner.release();
  // The host refused convergence for that refusal from 01:28:48 to 01:41:15; now it is admitted.
  for (const time of ["01:28:48", "01:31:10", "01:41:15"])
    expect(await ask("convergence", at(time))).toBe("granted");
});

it("lets a class that waited alone take every open share", async () => {
  const ask = await host();
  for (let call = 0; call < 3; call += 1)
    expect(await ask("owner_turns", start + call * 1_000)).toBe("granted");
});

it("keeps every class advancing through an hour of continuous foreground turns (ADR-0810)", async () => {
  const directory = await mkdtemp(join(tmpdir(), "lervo-share-fairness-"));
  const classes: ForegroundShareClass[] = ["owner_turns", "convergence", "maintenance"];
  const grants = new Map<ForegroundShareClass, number>(classes.map((name) => [name, 0]));
  let inFlight: { release(): Promise<void>; endsAt: number } | null = null;
  // Each class's resident asks once a minute, owner-turn work first; a call runs 90 seconds.
  for (let minute = 0; minute < 60; minute += 1) {
    const tick = start + minute * 60_000;
    if (inFlight !== null && inFlight.endsAt <= tick) {
      await inFlight.release();
      inFlight = null;
    }
    for (const [index, shareClass] of classes.entries()) {
      const call = await hold(directory, shareClass, tick + index);
      if (call === null || typeof call === "string") continue;
      grants.set(shareClass, (grants.get(shareClass) ?? 0) + 1);
      inFlight = { release: () => call.release(), endsAt: tick + 90_000 };
    }
  }
  await inFlight?.release();
  // The 15-minute share of ADR-0675 admitted four calls an hour for all classes together.
  for (const shareClass of classes) expect(grants.get(shareClass)).toBeGreaterThanOrEqual(9);
});

/** A convergence queue whose one stage is claimable at `availableAt`. */
function queue(availableAt: number) {
  return {
    outstandingCount: () => 1,
    outboxSummary: () => ({
      outstanding: 1,
      earliestAvailableAt: new Date(availableAt).toISOString(),
      earliestLeaseExpiresAt: null,
    }),
  };
}

it("counts a due stage the turn's spent call held back as convergence waiting", async () => {
  const directory = await mkdtemp(join(tmpdir(), "lervo-share-fairness-"));
  const ask = await host(directory);
  const now = Date.now();
  expect(await ask("owner_turns", now)).toBe("granted");
  const spent = { admissionDirectory: directory, liveWorkPending: async () => true };
  // Earlier work spent the call it shares with convergence, so the due stage never asks admission.
  await expect(
    convergenceStageAdmitted(
      { ...spent, providerQuantum: { remaining: 0 } },
      queue(now),
      "normalization_review",
    ),
  ).resolves.toBe(false);
  expect(await ask("owner_turns", now + 1_000)).toBe(KNOWLEDGE_FOREGROUND_YIELD);
  expect(await ask("convergence", now + 1_001)).toBe("granted");
});

it("counts no wait for a stage scheduled later or a turn that still holds its call", async () => {
  const directory = await mkdtemp(join(tmpdir(), "lervo-share-fairness-"));
  const ask = await host(directory);
  const now = Date.now();
  expect(await ask("owner_turns", now)).toBe("granted");
  const spent = { admissionDirectory: directory, liveWorkPending: async () => true };
  await expect(
    convergenceStageAdmitted(
      { ...spent, providerQuantum: { remaining: 0 } },
      queue(now + 3_600_000),
      "normalization_review",
    ),
  ).resolves.toBe(false);
  await expect(
    convergenceStageAdmitted(
      { ...spent, providerQuantum: { remaining: 1 } },
      queue(now),
      "normalization_review",
    ),
  ).resolves.toBe(true);
  expect(await ask("owner_turns", now + 1_000)).toBe("granted");
});

it("admits a stage that calls no provider after the turn's call is spent, and counts no wait (ADR-0901)", async () => {
  const directory = await mkdtemp(join(tmpdir(), "lervo-share-fairness-"));
  const ask = await host(directory);
  const now = Date.now();
  expect(await ask("owner_turns", now)).toBe("granted");
  const spent = {
    admissionDirectory: directory,
    liveWorkPending: async () => true,
    providerQuantum: { remaining: 0 },
  };
  const admitted = (stage: Parameters<typeof convergenceStageAdmitted>[2]) =>
    convergenceStageAdmitted(spent, queue(now), stage);
  await expect(admitted("canonical_integration")).resolves.toBe(true);
  await expect(admitted("normalization_apply")).resolves.toBe(true);
  expect(await ask("owner_turns", now + 1_000)).toBe("granted");
  // A stage that may call, or one that is not known, still waits for a turn with a call left.
  await expect(admitted("normalization_generation")).resolves.toBe(false);
  await expect(admitted("lifecycle_verification")).resolves.toBe(false);
  await expect(admitted(null)).resolves.toBe(false);
});

it("counts a class refused by a running call as waiting for the next open share", async () => {
  const directory = await mkdtemp(join(tmpdir(), "lervo-share-fairness-"));
  const ask = await host(directory);
  // A call admitted while no live work ran still runs when live work starts.
  const idle = await hold(directory, "maintenance", start, false, "/repo/held");
  if (idle === null || typeof idle === "string") throw new Error(String(idle));
  expect(await ask("convergence", start + 60_000)).toBe(KNOWLEDGE_FOREGROUND_YIELD);
  await idle.release();
  // The share is open, and convergence asked for it first.
  expect(await ask("owner_turns", start + 120_000)).toBe(KNOWLEDGE_FOREGROUND_YIELD);
  expect(await ask("convergence", start + 120_001)).toBe("granted");
});

it("holds a stage only while the share's call runs, and counts it as convergence waiting", async () => {
  const directory = await mkdtemp(join(tmpdir(), "lervo-share-fairness-"));
  const ask = await host(directory);
  const now = Date.now();
  const owner = await running(directory, "owner_turns", now);
  const context = {
    provider: "claude" as const,
    admissionDirectory: directory,
    liveWorkPending: async () => true,
  };
  await expect(admissionWaitHolds(context, KNOWLEDGE_FOREGROUND_YIELD)).resolves.toBe(true);
  await owner.release();
  // The turn still runs, but nothing is in flight: the stage goes on at once.
  await expect(admissionWaitHolds(context, KNOWLEDGE_FOREGROUND_YIELD)).resolves.toBe(false);
  expect(await ask("owner_turns", now + 1_000)).toBe(KNOWLEDGE_FOREGROUND_YIELD);
  expect(await ask("convergence", now + 1_001)).toBe("granted");
});

it("ignores a refusal dated more than one wait ahead of now, as after a clock step back", async () => {
  const directory = await mkdtemp(join(tmpdir(), "lervo-share-fairness-"));
  const ask = await host(directory);
  const ahead = start + 2 * FOREGROUND_SHARE_WAIT_MS;
  const maintenance = await running(directory, "maintenance", ahead);
  expect(await ask("convergence", ahead + 1)).toBe(KNOWLEDGE_FOREGROUND_YIELD);
  await maintenance.release();
  expect(await ask("owner_turns", ahead + 1 - FOREGROUND_SHARE_WAIT_MS)).toBe(
    KNOWLEDGE_FOREGROUND_YIELD,
  );
  expect(await ask("owner_turns", start)).toBe("granted");
});

it("gives a share neither class held to the one that waited for it", async () => {
  const directory = await mkdtemp(join(tmpdir(), "lervo-share-fairness-"));
  const ask = await host(directory);
  const maintenance = await running(directory, "maintenance", start);
  expect(await ask("convergence", start + 60_000)).toBe(KNOWLEDGE_FOREGROUND_YIELD);
  await maintenance.release();
  expect(await ask("owner_turns", start + 120_000)).toBe(KNOWLEDGE_FOREGROUND_YIELD);
  expect(await ask("convergence", start + 120_001)).toBe("granted");
});

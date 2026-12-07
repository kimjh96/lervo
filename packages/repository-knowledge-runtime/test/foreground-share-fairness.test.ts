import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

import {
  FOREGROUND_SHARE_SPACING_MS,
  KNOWLEDGE_FOREGROUND_YIELD,
} from "../src/foreground-share.js";
import {
  FOREGROUND_SHARE_WAIT_MS,
  type ForegroundShareClass,
} from "../src/foreground-share-fairness.js";
import { acquireKnowledgeProviderAdmission } from "../src/provider-admission.js";
import { admissionWaitHolds, convergenceStageAdmitted } from "../src/stage-admission-wait.js";

const start = Date.parse("2026-12-07T09:00:00.000Z");

/** One host's admission while a foreground turn runs the whole time. */
async function host(directory?: string) {
  const at = directory ?? (await mkdtemp(join(tmpdir(), "lervo-share-fairness-")));
  return async (shareClass: ForegroundShareClass, time: number): Promise<"granted" | string> => {
    try {
      const admission = await acquireKnowledgeProviderAdmission({
        repositoryRoot: "/repo/a",
        provider: "claude",
        shareClass,
        liveWorkPending: async () => true,
        directory: at,
        now: () => new Date(time),
      });
      if (admission === null) return "none";
      await admission.release();
      return "granted";
    } catch (error) {
      return (error as { code?: string }).code ?? String(error);
    }
  };
}

it("gives an open share to the class that waited for it, then back (ADR-0755)", async () => {
  const ask = await host();
  expect(await ask("owner_turns", start)).toBe("granted");
  // Convergence asks while the share is spent; its refusal keeps it waiting.
  expect(await ask("convergence", start + 60_000)).toBe(KNOWLEDGE_FOREGROUND_YIELD);
  // Owner-turn work runs first in the next worker turn, but the open share goes to convergence.
  const open = start + FOREGROUND_SHARE_SPACING_MS;
  expect(await ask("owner_turns", open)).toBe(KNOWLEDGE_FOREGROUND_YIELD);
  expect(await ask("convergence", open + 1)).toBe("granted");
  // Owner-turn work waited since, so the next open share is its own again.
  const next = open + 1 + FOREGROUND_SHARE_SPACING_MS;
  expect(await ask("convergence", next)).toBe(KNOWLEDGE_FOREGROUND_YIELD);
  expect(await ask("owner_turns", next + 1)).toBe("granted");
});

it("stops holding the share for a class that stopped asking for it", async () => {
  const ask = await host();
  expect(await ask("owner_turns", start)).toBe("granted");
  expect(await ask("convergence", start + 60_000)).toBe(KNOWLEDGE_FOREGROUND_YIELD);
  // Convergence's queue emptied: its last refusal is older than the wait, so it holds nothing.
  expect(await ask("owner_turns", start + 60_000 + FOREGROUND_SHARE_WAIT_MS + 1)).toBe("granted");
});

it("lets a class that waited alone take every open share", async () => {
  const ask = await host();
  for (let share = 0; share < 3; share += 1)
    expect(await ask("owner_turns", start + share * FOREGROUND_SHARE_SPACING_MS)).toBe("granted");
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
  // Owner-turn work spent the worker turn's one call, so the due stage never asks admission.
  await expect(
    convergenceStageAdmitted({ ...spent, providerQuantum: { remaining: 0 } }, queue(now)),
  ).resolves.toBe(false);
  const open = now + FOREGROUND_SHARE_SPACING_MS;
  expect(await ask("owner_turns", open)).toBe(KNOWLEDGE_FOREGROUND_YIELD);
  expect(await ask("convergence", open + 1)).toBe("granted");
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
    ),
  ).resolves.toBe(false);
  await expect(
    convergenceStageAdmitted({ ...spent, providerQuantum: { remaining: 1 } }, queue(now)),
  ).resolves.toBe(true);
  expect(await ask("owner_turns", now + FOREGROUND_SHARE_SPACING_MS)).toBe("granted");
});

/** Asks for admission and holds it, or returns the code it was refused with. */
async function hold(
  directory: string,
  shareClass: ForegroundShareClass,
  time: number,
  live: boolean,
) {
  try {
    return await acquireKnowledgeProviderAdmission({
      repositoryRoot: "/repo/held",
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

it("counts a class refused by a running call as waiting for the next open share", async () => {
  const directory = await mkdtemp(join(tmpdir(), "lervo-share-fairness-"));
  const ask = await host(directory);
  // A call admitted while no live work ran still runs when live work starts.
  const running = await hold(directory, "maintenance", start, false);
  if (running === null || typeof running === "string") throw new Error(String(running));
  expect(await ask("convergence", start + 60_000)).toBe(KNOWLEDGE_FOREGROUND_YIELD);
  await running.release();
  // The share is open, and convergence asked for it first.
  expect(await ask("owner_turns", start + 120_000)).toBe(KNOWLEDGE_FOREGROUND_YIELD);
  expect(await ask("convergence", start + 120_001)).toBe("granted");
});

it("counts a stage the running turn's share holds as convergence waiting", async () => {
  const directory = await mkdtemp(join(tmpdir(), "lervo-share-fairness-"));
  const ask = await host(directory);
  const now = Date.now();
  expect(await ask("owner_turns", now)).toBe("granted");
  const context = {
    provider: "claude" as const,
    admissionDirectory: directory,
    liveWorkPending: async () => true,
  };
  await expect(admissionWaitHolds(context, KNOWLEDGE_FOREGROUND_YIELD)).resolves.toBe(true);
  const open = now + FOREGROUND_SHARE_SPACING_MS;
  expect(await ask("owner_turns", open)).toBe(KNOWLEDGE_FOREGROUND_YIELD);
  expect(await ask("convergence", open + 1)).toBe("granted");
});

it("ignores a refusal dated ahead of now, as after a clock step back", async () => {
  const ask = await host();
  const ahead = start + 10 * FOREGROUND_SHARE_SPACING_MS;
  expect(await ask("maintenance", ahead)).toBe("granted");
  expect(await ask("convergence", ahead + 60_000)).toBe(KNOWLEDGE_FOREGROUND_YIELD);
  expect(await ask("owner_turns", start)).toBe("granted");
});

it("gives a share neither class held to the one that waited for it", async () => {
  const ask = await host();
  expect(await ask("maintenance", start)).toBe("granted");
  expect(await ask("convergence", start + 60_000)).toBe(KNOWLEDGE_FOREGROUND_YIELD);
  const open = start + FOREGROUND_SHARE_SPACING_MS;
  expect(await ask("owner_turns", open)).toBe(KNOWLEDGE_FOREGROUND_YIELD);
  expect(await ask("convergence", open + 1)).toBe("granted");
});

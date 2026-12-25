import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

import { KNOWLEDGE_FOREGROUND_YIELD } from "../src/foreground-share.js";
import {
  recordForegroundShareClassGrant,
  type ForegroundShareClass,
} from "../src/foreground-share-fairness.js";
import {
  foregroundShareBeforeGrant,
  returnForegroundShareGrant,
} from "../src/foreground-share-return.js";
import { acquireKnowledgeProviderAdmission } from "../src/provider-admission.js";
import { openAdmissionDatabase } from "../src/provider-admission-database.js";

const start = Date.parse("2026-12-07T09:00:00.000Z");

/** One host's admission while a foreground turn runs; `unused` ends a granted call without one. */
async function host() {
  const directory = await mkdtemp(join(tmpdir(), "lervo-share-return-"));
  const acquire = (shareClass: ForegroundShareClass, time: number, repositoryRoot: string) =>
    acquireKnowledgeProviderAdmission({
      repositoryRoot,
      provider: "claude",
      shareClass,
      liveWorkPending: async () => true,
      directory,
      now: () => new Date(time),
    });
  const ask = async (
    shareClass: ForegroundShareClass,
    time: number,
    repositoryRoot = "/repo/a",
  ): Promise<"granted" | string> => {
    try {
      const admission = await acquire(shareClass, time, repositoryRoot);
      if (admission === null) return "none";
      await admission.release();
      return "granted";
    } catch (error) {
      return (error as { code?: string }).code ?? String(error);
    }
  };
  return { acquire, ask, directory };
}

/**
 * Convergence was served; owner turns take the share while convergence is refused beside them, so
 * convergence waits. Whether owner turns then yield to it depends on whether their grant counted.
 */
async function ownerTurnsHeldWhileConvergenceWaits(unused: boolean) {
  const { acquire, ask } = await host();
  expect(await ask("convergence", start, "/repo/c")).toBe("granted");
  const held = await acquire("owner_turns", start + 1, "/repo/a");
  expect(held).not.toBeNull();
  expect(await ask("convergence", start + 2, "/repo/c")).toBe(KNOWLEDGE_FOREGROUND_YIELD);
  await held!.release(unused ? { unused: true } : undefined);
  // The refused repository is the oldest waiter, so it asks next; only the class order decides.
  return ask("owner_turns", start + 3, "/repo/c");
}

it("gives the class's grant back when an admitted call made none", async () => {
  // Owner turns were never served, so waiting convergence does not come before them.
  expect(await ownerTurnsHeldWhileConvergenceWaits(true)).toBe("granted");
});

it("counts the grant of a call that ran, so the waiting class comes first", async () => {
  expect(await ownerTurnsHeldWhileConvergenceWaits(false)).toBe(KNOWLEDGE_FOREGROUND_YIELD);
});

it("keeps a refusal made while the returned grant was held, so that class still waits", async () => {
  const { acquire, ask } = await host();
  expect(await ask("convergence", start, "/repo/c")).toBe("granted");
  const held = await acquire("owner_turns", start + 1, "/repo/a");
  expect(held).not.toBeNull();
  // Refused while the grant is held, owner turns wait; the unused grant goes back.
  expect(await ask("owner_turns", start + 2, "/repo/b")).toBe(KNOWLEDGE_FOREGROUND_YIELD);
  await held!.release({ unused: true });
  // Convergence was served more recently than owner turns, so it yields to them.
  expect(await ask("convergence", start + 3, "/repo/c")).toBe(KNOWLEDGE_FOREGROUND_YIELD);
  expect(await ask("owner_turns", start + 4, "/repo/b")).toBe("granted");
});

it("never undoes a grant made after the one it returns", async () => {
  const { directory } = await host();
  const db = await openAdmissionDatabase(directory);
  try {
    const later = start + 60_000;
    const grant = foregroundShareBeforeGrant(db, { shareClass: "owner_turns", grantedAt: start });
    recordForegroundShareClassGrant(db, "owner_turns", start);
    recordForegroundShareClassGrant(db, "owner_turns", later);
    returnForegroundShareGrant(db, grant);
    expect(
      db
        .prepare("SELECT granted_at FROM foreground_share_classes WHERE share_class=?")
        .get("owner_turns"),
    ).toEqual({ granted_at: later });
  } finally {
    db.close();
  }
});

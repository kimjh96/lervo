import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

import {
  FOREGROUND_SHARE_SPACING_MS,
  KNOWLEDGE_FOREGROUND_YIELD,
  latestForegroundShareGrant,
  recordForegroundShareGrant,
} from "../src/foreground-share.js";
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
  const ask = async (
    shareClass: ForegroundShareClass,
    time: number,
    unused = false,
    repositoryRoot = "/repo/a",
  ): Promise<"granted" | string> => {
    try {
      const admission = await acquireKnowledgeProviderAdmission({
        repositoryRoot,
        provider: "claude",
        shareClass,
        liveWorkPending: async () => true,
        directory,
        now: () => new Date(time),
      });
      if (admission === null) return "none";
      await admission.release(unused ? { unused: true } : undefined);
      return "granted";
    } catch (error) {
      return (error as { code?: string }).code ?? String(error);
    }
  };
  return { ask, directory };
}

it("gives the share back when an admitted call made none", async () => {
  const { ask } = await host();
  expect(await ask("owner_turns", start, true)).toBe("granted");
  expect(await ask("maintenance", start + 1, false, "/repo/other")).toBe("granted");
  // The call that ran spends the share as before.
  expect(await ask("owner_turns", start + 2)).toBe(KNOWLEDGE_FOREGROUND_YIELD);
});

it("leaves the share where an earlier call left it, with the waiting class still first", async () => {
  const { ask } = await host();
  expect(await ask("owner_turns", start)).toBe("granted");
  expect(await ask("convergence", start + 60_000)).toBe(KNOWLEDGE_FOREGROUND_YIELD);
  const open = start + FOREGROUND_SHARE_SPACING_MS;
  // Convergence takes the open share but makes no call: it still waits, and owner turns yield.
  expect(await ask("convergence", open, true)).toBe("granted");
  expect(await ask("owner_turns", open + 1)).toBe(KNOWLEDGE_FOREGROUND_YIELD);
  expect(await ask("convergence", open + 2)).toBe("granted");
  expect(await ask("owner_turns", open + 3)).toBe(KNOWLEDGE_FOREGROUND_YIELD);
});

it("never undoes a grant made after the one it returns", async () => {
  const { directory } = await host();
  const db = await openAdmissionDatabase(directory);
  try {
    const later = start + FOREGROUND_SHARE_SPACING_MS;
    const grant = foregroundShareBeforeGrant(db, {
      repositoryHash: "a",
      shareClass: "owner_turns",
      grantedAt: start,
    });
    recordForegroundShareGrant(db, "a", start);
    recordForegroundShareClassGrant(db, "owner_turns", start);
    recordForegroundShareGrant(db, "b", later);
    recordForegroundShareClassGrant(db, "owner_turns", later);
    returnForegroundShareGrant(db, grant);
    expect(latestForegroundShareGrant(db)).toBe(later);
    expect(
      db
        .prepare("SELECT granted_at FROM foreground_share_classes WHERE share_class=?")
        .get("owner_turns"),
    ).toEqual({ granted_at: later });
  } finally {
    db.close();
  }
});

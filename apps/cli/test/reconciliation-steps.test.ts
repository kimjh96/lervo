// pli_4d81b213: each operation of a turn's reconciliation is its own stage, starts only before the
// deadline, and a read that outlives it leaves the turn unverified, never checked.
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { reconcileConversationTurn } from "../src/conversation-turn-reconciliation.js";
import type { ClaimingConversationPorts } from "../src/claim-conversation.js";
import {
  RECONCILIATION_DEADLINE_EXCEEDED,
  reconciliationSteps,
  type ReconciliationStageTimer,
} from "../src/reconciliation-steps.js";

const never = <T>() => new Promise<T>(() => undefined);

/** A stage timer that lists the stages it timed, in order. */
function recordingTimer() {
  const timed: string[] = [];
  const time: ReconciliationStageTimer = (stage, operation) => {
    timed.push(stage);
    return operation();
  };
  return { timed, time };
}

describe("reconciliation steps", () => {
  it("times a step as its stage and returns its result", async () => {
    const { timed, time } = recordingTimer();
    const steps = reconciliationSteps(performance.now() + 5_000, time);
    await expect(steps.read("reconciliation_lookup", () => Promise.resolve(1))).resolves.toBe(1);
    await expect(steps.write("reconciliation_lease", () => Promise.resolve(2))).resolves.toBe(2);
    expect(timed).toEqual(["reconciliation_lookup", "reconciliation_lease"]);
  });

  it("starts no read or write past the deadline, and times none", async () => {
    const { timed, time } = recordingTimer();
    const steps = reconciliationSteps(performance.now() - 1, time);
    let ran = false;
    const run = () => {
      ran = true;
      return Promise.resolve();
    };
    await expect(steps.read("reconciliation_listing", run)).rejects.toMatchObject({
      code: RECONCILIATION_DEADLINE_EXCEEDED,
    });
    await expect(steps.write("reconciliation_record", run)).rejects.toMatchObject({
      code: RECONCILIATION_DEADLINE_EXCEEDED,
    });
    expect(ran).toBe(false);
    expect(timed).toEqual([]);
    // Recording that the turn ended unchecked still runs.
    await steps.record("reconciliation_settlement", run);
    expect(ran).toBe(true);
  });

  it("gives up a read at the deadline, and lets a started write finish", async () => {
    const steps = reconciliationSteps(performance.now() + 30);
    await expect(steps.read("reconciliation_refusals", never)).rejects.toMatchObject({
      code: RECONCILIATION_DEADLINE_EXCEEDED,
    });
    const slow = new Promise<string>((resolve) => setTimeout(() => resolve("written"), 60));
    const write = reconciliationSteps(performance.now() + 30).write(
      "reconciliation_settlement",
      () => slow,
    );
    await expect(write).resolves.toBe("written");
  });
});

describe("a turn's reconciliation that runs out of time", () => {
  let home: string | undefined;
  afterEach(async () => {
    if (home !== undefined) await rm(home, { recursive: true, force: true });
    home = undefined;
  });

  /** Ports whose lookup never answers: the session might write for a conversation. */
  const hangingLookup: ClaimingConversationPorts = {
    coordinationEnabled: never,
    launchOfSession: never,
    registeredRoot: never,
    terminalRoots: never,
    workspaces: never,
  };

  it("blocks the first Stop as unverified when the lookup outlives the deadline", async () => {
    const { timed, time } = recordingTimer();
    const result = await reconcileConversationTurn({
      provider: "claude",
      providerSessionId: "session-lookup-hangs",
      workingDirectory: tmpdir(),
      final: false,
      deadline: performance.now() + 50,
      ports: hangingLookup,
      stages: time,
    });
    expect(result.blockReason).toContain(RECONCILIATION_DEADLINE_EXCEEDED);
    expect(result.reconciliation).toBeNull();
    expect(timed).toEqual(["reconciliation_lookup"]);
  });

  it("records the final run's unchecked turn for the resident, and lets it end", async () => {
    home = await mkdtemp(join(tmpdir(), "lervo-reconciliation-steps-"));
    const waitsPath = join(home, "turn-check-waits.json");
    const result = await reconcileConversationTurn({
      provider: "claude",
      providerSessionId: "session-final-hangs",
      workingDirectory: tmpdir(),
      final: true,
      deadline: performance.now() + 50,
      ports: hangingLookup,
      waitsPath,
    });
    expect(result.blockReason).toBeNull();
    const waits = await readFile(waitsPath, "utf8");
    expect(waits).toContain("session-final-hangs");
    expect(waits).toContain(RECONCILIATION_DEADLINE_EXCEEDED);
  });

  it("still lets a session outside every conversation end when the lookup fails", async () => {
    const result = await reconcileConversationTurn({
      provider: "claude",
      providerSessionId: "session-lookup-fails",
      workingDirectory: tmpdir(),
      final: false,
      deadline: performance.now() + 5_000,
      ports: { ...hangingLookup, launchOfSession: () => Promise.reject(new Error("unreadable")) },
    });
    expect(result).toEqual({ blockReason: null, reconciliation: null });
  });
});

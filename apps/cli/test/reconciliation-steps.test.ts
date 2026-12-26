// ADR-0981: a turn's reconciliation starts no step past its deadline and gives up a read that
// outlives it, and either leaves the turn unverified.
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { reconcileConversationTurn } from "../src/conversation-turn-reconciliation.js";
import {
  RECONCILIATION_DEADLINE_EXCEEDED,
  reconciliationSteps,
} from "../src/reconciliation-steps.js";
import { claimFixture, type ClaimFixture } from "./conversation-claim-fixture.js";

const DEADLINE_MS = 60_000;

/** The steps asked for and started, and the one before which the clock passes the deadline. */
const clock = vi.hoisted(() => ({ asked: 0, started: [] as string[], lateAt: 0, skew: 0 }));
vi.mock("../src/reconciliation-steps.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/reconciliation-steps.js")>();
  return {
    ...actual,
    reconciliationSteps: (deadline: number) => {
      const steps = actual.reconciliationSteps(deadline);
      const watched =
        (kind: "read" | "write") =>
        <T>(operation: () => Promise<T>) => {
          clock.asked += 1;
          if (clock.asked === clock.lateAt) clock.skew = 2 * 60_000;
          return steps[kind](() => {
            clock.started.push(kind);
            return operation();
          });
        };
      return { read: watched("read"), write: watched("write") };
    },
  };
});

/** The clock passes the deadline just before step `lateAt` would start; never for 0. */
function passDeadlineBefore(lateAt: number): void {
  Object.assign(clock, { asked: 0, started: [], lateAt, skew: 0 });
  const realNow = performance.now.bind(performance);
  vi.spyOn(performance, "now").mockImplementation(() => realNow() + clock.skew);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("one step", () => {
  it("does not start a read or a write once the deadline passed", async () => {
    passDeadlineBefore(0);
    const steps = reconciliationSteps(performance.now() - 1);
    const operation = vi.fn(async () => "done");
    for (const run of [steps.read(operation), steps.write(operation)])
      await expect(run).rejects.toMatchObject({ code: RECONCILIATION_DEADLINE_EXCEEDED });
    expect(operation).not.toHaveBeenCalled();
  });

  it("gives up a read at the deadline and lets a started write finish", async () => {
    passDeadlineBefore(0);
    const steps = reconciliationSteps(performance.now() + 30);
    const slow = () =>
      new Promise<string>((done) => {
        setTimeout(() => done("done"), 120);
      });
    const [read, write] = await Promise.allSettled([steps.read(slow), steps.write(slow)]);
    expect(read).toMatchObject({
      status: "rejected",
      reason: { code: RECONCILIATION_DEADLINE_EXCEEDED },
    });
    expect(write).toEqual({ status: "fulfilled", value: "done" });
  });
});

describe("each step of a turn's reconciliation", () => {
  let app: ClaimFixture;
  beforeAll(async () => {
    app = await claimFixture();
    await writeFile(resolve(app.second.worktree, "src/b.ts"), "export const b = 1;\n");
  }, 60_000);
  afterAll(async () => {
    await app.cleanup();
  });

  const turn = (final = false) =>
    reconcileConversationTurn({
      provider: "claude",
      providerSessionId: app.second.sessionId,
      workingDirectory: app.second.worktree,
      final,
      deadline: performance.now() + DEADLINE_MS,
    });

  // The lookup, the refusals, the workspaces, the assignment, the changed paths, the store, the
  // change record, the other holders' changes, and the path key.
  it.each([1, 2, 3, 4, 5, 6, 7, 8, 9])(
    "does not start step %i past the deadline, and leaves the turn unverified",
    async (step) => {
      passDeadlineBefore(step);
      const result = await turn();
      expect(clock.started).toHaveLength(step - 1);
      expect(result).toMatchObject({
        reconciliation: { status: "deferred", code: RECONCILIATION_DEADLINE_EXCEEDED },
        unverified: RECONCILIATION_DEADLINE_EXCEEDED,
      });
      expect(result.blockReason).toContain(RECONCILIATION_DEADLINE_EXCEEDED);
    },
  );

  it("does not settle the claims past the deadline, and checks once time is left", async () => {
    passDeadlineBefore(10);
    expect((await turn()).reconciliation).toMatchObject({ status: "reconciled" });
    expect(clock.started).toHaveLength(9);
    passDeadlineBefore(0);
    const checked = await turn();
    expect(checked).toMatchObject({ blockReason: null, reconciliation: { status: "reconciled" } });
    expect(checked.unverified).toBeUndefined();
    expect(clock.started).toEqual([
      ...["read", "read", "read", "read", "read"],
      ...["write", "write", "read", "write", "write"],
    ]);
  });
});

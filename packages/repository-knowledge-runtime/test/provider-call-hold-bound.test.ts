import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { sha256, type KnowledgeConvergenceInput } from "@lervo/repository-knowledge";

import { boundFullCycleHold } from "../src/full-cycle-hold-bound.js";
import { acquireKnowledgeProviderAdmission } from "../src/provider-admission.js";
import { reserveConvergenceProviderCall } from "../src/provider-budget.js";
import { withKnowledgeProviderAdmission } from "../src/provider-call.js";
import type { ConvergenceRuntimeContext } from "../src/stage-context.js";
import type { ConvergenceAssignmentAuthority } from "../src/workforce.js";

vi.mock("../src/provider-admission.js", () => ({ acquireKnowledgeProviderAdmission: vi.fn() }));
vi.mock("../src/provider-budget.js", () => ({ reserveConvergenceProviderCall: vi.fn() }));

const MINUTE = 60_000;
const MAXIMUM_CALLS = 3;
const state = {
  obligationId: "kconv_hold_bound",
  snapshotHash: sha256("source"),
} as unknown as KnowledgeConvergenceInput;

let charged = 0;
beforeEach(() => {
  vi.useFakeTimers();
  charged = 0;
  vi.mocked(acquireKnowledgeProviderAdmission).mockResolvedValue({
    observationHash: sha256("admission"),
    release: async () => {},
  });
  // The batch's durable budget: a call stays charged however it ends.
  vi.mocked(reserveConvergenceProviderCall).mockImplementation(async ({ maximumCalls }) => {
    if (charged >= maximumCalls) throw new Error("normalization_budget_exceeded");
    charged += 1;
    return charged;
  });
});
afterEach(() => {
  vi.useRealTimers();
});

/** One turn's hold of the slot, and a batch call in it that answers after five minutes. */
function turn(waiting: { repository: boolean; upgrade: boolean }) {
  const hold = boundFullCycleHold(
    {
      contended: async () => waiting.repository || waiting.upgrade,
      preempted: async () => waiting.upgrade,
    },
    Date.now,
  );
  const context = {
    storage: { paths: { repositoryRoot: "/repository" }, events: {}, artifacts: {} },
    provider: "claude",
    signal: new AbortController().signal,
    liveWorkPending: async () => false,
    assertSourceExact: () => {},
    assertSourceCurrent: () => {},
    yieldToUpgrade: hold.mustAbandon,
    abandonCall: hold.mustAbandonCall,
  } as unknown as ConvergenceRuntimeContext;
  const call = () =>
    withKnowledgeProviderAdmission({
      context,
      state,
      authority: { assertCurrent: async () => {} } as unknown as ConvergenceAssignmentAuthority,
      budget: { batchId: "batch", maximumCalls: MAXIMUM_CALLS },
      run: (_admission, signal) =>
        new Promise<string>((resolve, reject) => {
          const answer = setTimeout(() => resolve("answer"), 5 * MINUTE);
          signal.addEventListener("abort", () => {
            clearTimeout(answer);
            reject(new Error("The provider process was cancelled."));
          });
        }),
    }).catch((error: { code?: string }) => error.code);
  return { call, end: hold.end };
}

it("lets a call in flight end past the bound while a repository waits (ADR-0982)", async () => {
  const { call, end } = turn({ repository: true, upgrade: false });
  await vi.advanceTimersByTimeAsync(18 * MINUTE);
  const outcome = call();
  await vi.advanceTimersByTimeAsync(5 * MINUTE);
  expect(await outcome).toBe("answer");
  end();
});

it("puts a batch's call off more often than its budget allows, and it still finishes (ADR-0982)", async () => {
  for (let turns = 0; turns < MAXIMUM_CALLS + 1; turns += 1) {
    const { call, end } = turn({ repository: true, upgrade: false });
    await vi.advanceTimersByTimeAsync(21 * MINUTE);
    expect(await call()).toBe("knowledge_capacity_unavailable");
    end();
  }
  expect(charged).toBe(0);
  const { call, end } = turn({ repository: true, upgrade: false });
  const outcome = call();
  await vi.advanceTimersByTimeAsync(5 * MINUTE);
  expect(await outcome).toBe("answer");
  expect(charged).toBe(1);
  end();
});

it("still gives a call in flight up for an upgrade, which charges it (ADR-0587)", async () => {
  const waiting = { repository: false, upgrade: false };
  const { call, end } = turn(waiting);
  const outcome = call();
  await vi.advanceTimersByTimeAsync(MINUTE);
  waiting.upgrade = true;
  await vi.advanceTimersByTimeAsync(2_000);
  expect(await outcome).toBe("knowledge_capacity_unavailable");
  expect(charged).toBe(1);
  end();
});

import {
  defaultDocumentFreshnessPolicy,
  type DocumentFreshnessCandidateV1,
  type DocumentFreshnessCrossCheckReview,
} from "@lervo/repository-knowledge";
import { describe, expect, it } from "vitest";

import {
  freshnessCrossCheckDay,
  freshnessCrossCheckNextCall,
  freshnessCrossChecksDue,
} from "../src/freshness-cross-check-budget.js";
import { freshnessBackoffDue } from "../src/freshness-debt-state.js";
import { heldFreshnessCandidates } from "../src/freshness-held-candidates.js";
import { emptyFreshnessCycleState } from "../src/freshness-state-store.js";

const now = new Date("2026-12-23T12:00:00.000Z");
const today = "2026-12-23";
const tomorrow = "2026-12-24T00:00:00.000Z";
const policy = defaultDocumentFreshnessPolicy;
const BOUND = policy.maximumTokensPerCandidate - 1_500;

const settled: DocumentFreshnessCrossCheckReview = {
  status: "settled",
  inputHash: `sha256:${"5".repeat(64)}`,
  runId: null,
  reviewerProvider: null,
  outcome: "unavailable",
  unavailableReason: "cross_check_provider_failed",
  verdicts: [],
  tokensObserved: BOUND,
  deferrals: 0,
  settledAt: "2026-12-23T10:00:00.000Z",
};

/** A candidate whose failed call was charged in full; its retry has the same bound again. */
function failed(
  name: string,
  overrides: Partial<DocumentFreshnessCandidateV1> = {},
): DocumentFreshnessCandidateV1 {
  return {
    candidateId: name,
    documentPath: `docs/${name}.md`,
    state: "verified_pending_cross_check",
    crossCheck: "unavailable",
    crossCheckReview: settled,
    crossCheckUnansweredTokens: BOUND,
    tokensObserved: policy.maximumTokensPerCandidate,
    createdAt: "2026-12-23T09:00:00.000Z",
    updatedAt: "2026-12-23T10:00:00.000Z",
    ...overrides,
  } as DocumentFreshnessCandidateV1;
}

function rearmed(name: string, retries: number): DocumentFreshnessCandidateV1 {
  return failed(name, {
    state: "generated",
    crossCheck: "not_required",
    crossCheckReview: {
      ...settled,
      status: "pending",
      outcome: null,
      unavailableReason: null,
      tokensObserved: 0,
      settledAt: null,
      retries,
    },
  });
}

const budget = (remaining: number, day = today) => ({
  ...emptyFreshnessCycleState().budget,
  day,
  tokensUsed: policy.maximumTokensPerDay - remaining,
});
const dayWith = (remaining: number, day = today) =>
  freshnessCrossCheckDay(budget(remaining, day), policy, now);

describe("when a cross-check call can run (ADR-0914)", () => {
  it("runs a retry after its backoff, or on the next UTC day when today cannot pay its bound", () => {
    expect(freshnessCrossCheckNextCall(failed("a"), dayWith(BOUND))).toEqual({
      at: new Date("2026-12-23T11:00:00.000Z"),
      waitsForDailyBudget: false,
    });
    expect(freshnessCrossCheckNextCall(failed("a"), dayWith(BOUND - 1))).toEqual({
      at: new Date(tomorrow),
      waitsForDailyBudget: true,
    });
  });

  it("names the backoff, not the budget, when the backoff ends on a later day", () => {
    const backingOff = failed("a", { crossCheckReview: { ...settled, retries: 5 } });
    expect(freshnessCrossCheckNextCall(backingOff, dayWith(0))).toEqual({
      at: new Date("2026-12-24T18:00:00.000Z"),
      waitsForDailyBudget: false,
    });
  });

  it("counts nothing spent on an earlier day", () => {
    expect(dayWith(0, "2026-12-22").dailyRemaining).toBe(policy.maximumTokensPerDay);
  });

  it("selects only the calls the day can pay together, a pending one before older retries", () => {
    const candidates = [
      failed("newer", { createdAt: "2026-12-23T09:30:00.000Z" }),
      failed("older", { createdAt: "2026-12-23T08:00:00.000Z" }),
      rearmed("pending", 1),
    ];
    const due = (remaining: number) => [...freshnessCrossChecksDue(candidates, dayWith(remaining))];
    expect(due(3 * BOUND)).toEqual(["pending", "older", "newer"]);
    expect(due(2 * BOUND)).toEqual(["pending", "older"]);
    expect(due(BOUND)).toEqual(["pending"]);
    expect(due(BOUND - 1)).toEqual([]);
  });

  it("lets a smaller call run past one the day cannot pay", () => {
    const large = failed("large", { createdAt: "2026-12-23T08:00:00.000Z" });
    const small = failed("small", { crossCheckUnansweredTokens: 9_000 });
    expect([...freshnessCrossChecksDue([large, small], dayWith(9_000))]).toEqual(["small"]);
  });

  it("does not reopen the stage for a retry or a pending call today cannot pay", () => {
    for (const candidate of [failed("a"), rearmed("a", 1), rearmed("a", 0)]) {
      const due = (remaining: number) =>
        freshnessBackoffDue(
          { ...emptyFreshnessCycleState(), budget: budget(remaining) },
          [candidate],
          now,
          policy,
        );
      expect(due(BOUND)).toBe(true);
      expect(due(BOUND - 1)).toBe(false);
    }
  });
});

describe("what Lervo shows of a held cross-check (ADR-0914)", () => {
  it("keeps every candidate and calls the budget unknown when the policy cannot be read", async () => {
    const held = await heldFreshnessCandidates({
      root: "/nonexistent-lervo-root",
      candidates: [failed("a"), rearmed("retry", 1), rearmed("first", 0)],
      budget: budget(0),
      now,
    });
    expect(
      held.map(({ candidateId, retryAt, waitsForDailyBudget }) => ({
        candidateId,
        retryAt,
        waitsForDailyBudget,
      })),
    ).toEqual([
      { candidateId: "a", retryAt: "2026-12-23T11:00:00.000Z", waitsForDailyBudget: null },
      { candidateId: "retry", retryAt: null, waitsForDailyBudget: null },
    ]);
  });
});

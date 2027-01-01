import { expect, it } from "vitest";
import type { EventEnvelope } from "@lervo/schemas";

import type { KnowledgeConvergenceStatus } from "../src/knowledge-convergence-contract.js";
import { uncountedConvergenceStatus } from "../src/knowledge-convergence-status.js";

const counts = (normalization: number) => ({
  canonicalization: 0,
  normalization,
  lifecycle: 0,
  historical: 0,
});
const status = (
  debt: Pick<KnowledgeConvergenceStatus, "debtCounts" | "lastCountedDebt">,
): KnowledgeConvergenceStatus => ({
  transport: "ready",
  state: "queued",
  outstanding: 1,
  oldestAgeMilliseconds: 5,
  activeStage: "assessment",
  reason: null,
  lastVerifiedCurrency: null,
  ...debt,
});
const opened = (occurredAt: string, normalization: number) => ({
  listNewestFirst: () => [
    { occurredAt, payload: { debtCounts: counts(normalization) } } as unknown as EventEnvelope,
  ],
});
const EARLIER = "2026-12-30T23:07:00.000Z";
const LATER = "2027-01-01T07:33:00.000Z";

it.each([
  {
    newest: "an obligation opened after the observation",
    events: opened(LATER, 1_520),
    debt: { debtCounts: counts(1_393) },
    observedAt: EARLIER,
    expected: { countedAt: LATER, debtCounts: counts(1_520) },
  },
  {
    newest: "the observation itself",
    events: opened(EARLIER, 1_393),
    debt: { debtCounts: counts(0) },
    observedAt: LATER,
    expected: { countedAt: LATER, debtCounts: counts(0) },
  },
  {
    newest: "the count an uncounted observation named",
    events: { listNewestFirst: () => [] },
    debt: {
      debtCounts: null,
      lastCountedDebt: { countedAt: EARLIER, debtCounts: counts(1_393) },
    },
    observedAt: LATER,
    expected: { countedAt: EARLIER, debtCounts: counts(1_393) },
  },
])(
  "names $newest as the last count, and the debt now as unknown",
  ({ events, debt, observedAt, expected }) => {
    expect(uncountedConvergenceStatus(events, { status: status(debt), observedAt })).toEqual({
      ...status({ debtCounts: null }),
      lastCountedDebt: expected,
    });
  },
);

it("names no count when none was ever made", () => {
  expect(
    uncountedConvergenceStatus(
      { listNewestFirst: () => [] },
      { status: status({ debtCounts: null }), observedAt: EARLIER },
    ),
  ).toEqual(status({ debtCounts: null }));
});

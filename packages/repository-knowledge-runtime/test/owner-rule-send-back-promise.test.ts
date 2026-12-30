// ADR-1118: when a call may let a promise wait, as a pure decision on what its send-back keeps.
import { describe, expect, it } from "vitest";

import { promiseStanding, type SentBackPromise } from "../src/index.js";

const NOW = new Date("2026-12-30T10:00:00.000Z");
const seconds = (ago: number) => new Date(NOW.getTime() - ago * 1_000).toISOString();
const standing = (
  promise: Partial<SentBackPromise>,
  brought: boolean | null = true,
  canAsk = true,
) =>
  promiseStanding(
    {
      promise: {
        agentId: "agt_yuna",
        endedAt: seconds(900),
        through: 1,
        quotes: ["I will count."],
        ...promise,
      },
    },
    { brought, canAsk },
    NOW,
  );
const unknown = (reason: string) => ({ status: "unknown", reason });

describe("how a promise stands at a tool call (ADR-1118)", () => {
  it("waits only for a check that this call starts or that runs", () => {
    expect(standing({})).toEqual({ status: "ask" });
    expect(standing({}, true, false)).toEqual(unknown("check_unavailable"));
    expect(standing({ asking: seconds(5) }, true, false)).toEqual({ status: "asking" });
    expect(standing({ asking: seconds(121) })).toEqual(unknown("check_unfinished"));
  });

  it("is as judged when no record was brought, whether or not the call can ask", () => {
    expect(standing({}, false)).toEqual({ status: "as_judged" });
    expect(standing({ checks: 3 }, false, false)).toEqual({ status: "as_judged" });
    expect(promiseStanding({}, { brought: null, canAsk: false }, NOW)).toEqual({
      status: "as_judged",
    });
  });

  it("never waits when the records brought since could not be read", () => {
    expect(standing({}, null)).toEqual(unknown("work_unreadable"));
  });

  it("is unknown after the last check, and after one that gave no answer", () => {
    expect(standing({ checks: 2 })).toEqual({ status: "ask" });
    expect(standing({ checks: 3 })).toEqual(unknown("checks_spent"));
    expect(standing({ unasked: "check_unanswered" })).toEqual(unknown("check_unanswered"));
  });
});

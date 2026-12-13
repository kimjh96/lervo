// ADR-0717: the host check slots appear in operating attention only while heavy checks wait in
// line or did in the last hour, with counts and durations only.
import { describe, expect, it } from "vitest";

import type { CheckSlotSnapshot } from "@lervo/node-work-admission";

import { checkSlotAttentionItems } from "../src/check-slot-attention.js";

const observedAt = new Date("2026-12-04T08:30:00.000Z");
const quiet: CheckSlotSnapshot = {
  cap: { cap: 3, source: "auto", parallelism: 10 },
  holding: 3,
  waiting: 0,
  longestCurrentWaitMs: 0,
  lastHour: { waited: 2, longestWaitMs: 4000, gaveUp: 0, abandoned: 0, since: null },
};

describe("check slots in operating attention (ADR-0717)", () => {
  it("adds nothing while nothing waits and the last hour's waits were short", () => {
    expect(checkSlotAttentionItems(quiet, observedAt)).toEqual([]);
    expect(checkSlotAttentionItems(null, observedAt)).toEqual([]);
  });

  it("adds one informational item while a ticket waits, and after a long or given-up wait", () => {
    const [waiting] = checkSlotAttentionItems(
      { ...quiet, waiting: 4, longestCurrentWaitMs: 31_000 },
      observedAt,
    );
    expect(waiting).toMatchObject({
      kind: "heavy_check_queue",
      itemId: "heavy_check_queue",
      state: "informational",
      cap: 3,
      capSource: "auto",
      holding: 3,
      waiting: 4,
      longestCurrentWaitMs: 31_000,
      since: observedAt.toISOString(),
      actionOwner: "host resident",
      requiresUserAction: false,
      blocking: false,
    });
    const since = "2026-12-04T08:00:00.000Z";
    expect(
      checkSlotAttentionItems(
        { ...quiet, lastHour: { ...quiet.lastHour, gaveUp: 1, since } },
        observedAt,
      ),
    ).toMatchObject([{ lastHourGaveUp: 1, since }]);
    expect(
      checkSlotAttentionItems(
        { ...quiet, lastHour: { ...quiet.lastHour, longestWaitMs: 5000, since } },
        observedAt,
      ),
    ).toHaveLength(1);
  });
});

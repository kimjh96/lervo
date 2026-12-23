import { describe, expect, it } from "vitest";

import { ruleDeliveryLines } from "../src/knowledge-rule-delivery-lines.js";

const none = { deliveries: 0, withRules: 0, denied: 0, wholeRules: 0 };

describe("the day report's rule reach lines (ADR-0853)", () => {
  it("count each kind of call against all recorded deliveries, unknown kinds included", () => {
    const text = ruleDeliveryLines({
      status: "read",
      afterSeq: 0,
      throughSeq: 9,
      agents: [
        {
          agentId: null,
          writingTurns: 3,
          heldTurns: 1,
          missingTurns: 1,
          unprovenTurns: 1,
          writtenPaths: 4,
          deliveries: {
            action: none,
            write: none,
            possible_write: { deliveries: 3, withRules: 2, denied: 1, wholeRules: 7 },
            read: none,
            unknown: { deliveries: 2, withRules: 2, denied: 0, wholeRules: 1 },
          },
        },
      ],
    }).join("\n");
    expect(text).toContain(
      "no agent known · 3 turns wrote or may have written, 4 paths known written",
    );
    expect(text).toContain("1 not proven");
    expect(text).toMatch(/3 of 5 recorded tool call deliveries at commands that may write/u);
    expect(text).toMatch(/2 of 5 recorded tool call deliveries at calls of unknown kind/u);
    expect(text).not.toContain("at reads");
  });

  it("tell an unread store and an older report from a day without deliveries", () => {
    const unread = ruleDeliveryLines({ status: "unreadable", reason: "store_busy" });
    const older = ruleDeliveryLines(undefined);
    const empty = ruleDeliveryLines({ status: "read", afterSeq: 0, throughSeq: 0, agents: [] });
    expect(unread.join()).toContain("could not be read from the knowledge store: store_busy");
    expect(older.join()).toContain("not recorded when this report was written");
    expect(empty.join()).toContain("no delivery or turn recorded on the day");
  });
});

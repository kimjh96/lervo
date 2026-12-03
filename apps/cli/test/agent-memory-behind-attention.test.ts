import { describe, expect, it } from "vitest";

import { agentMemoryBehindAttentionItems } from "../src/agent-memory-behind-attention.js";

const now = new Date("2026-12-03T12:00:00.000Z");
const empty = {
  queued: 0,
  oldestEnqueuedAt: null,
  unreadable: 0,
  abandoned: 0,
  newestSetAsideAt: null,
};

describe("the agent memory behind notice (ADR-0693)", () => {
  it("stays quiet while the queue is younger than a day and nothing was set aside", () => {
    expect(agentMemoryBehindAttentionItems(null, now)).toEqual([]);
    expect(agentMemoryBehindAttentionItems(empty, now)).toEqual([]);
    expect(
      agentMemoryBehindAttentionItems(
        { ...empty, queued: 64, oldestEnqueuedAt: "2026-12-02T12:30:00.000Z" },
        now,
      ),
    ).toEqual([]);
  });

  it("shows a queue whose oldest turn ended more than a day ago as Lervo's own debt", () => {
    const [item] = agentMemoryBehindAttentionItems(
      { ...empty, queued: 64, oldestEnqueuedAt: "2026-12-02T11:00:00.000Z" },
      now,
    );
    expect(item).toMatchObject({
      kind: "agent_memory_behind",
      state: "informational",
      queued: 64,
      since: "2026-12-02T11:00:00.000Z",
      ageSeconds: 90_000,
      actionOwner: "agent",
      requiresUserAction: false,
      blocking: false,
    });
    expect(item?.instruction).toContain("64 turns wait for capture");
  });

  it("shows records set aside lately even when the queue keeps up", () => {
    const [item] = agentMemoryBehindAttentionItems(
      {
        ...empty,
        queued: 1,
        oldestEnqueuedAt: "2026-12-03T11:59:00.000Z",
        unreadable: 1,
        abandoned: 2,
        newestSetAsideAt: "2026-12-03T10:00:00.000Z",
      },
      now,
    );
    expect(item).toMatchObject({ since: "2026-12-03T10:00:00.000Z", unreadable: 1, abandoned: 2 });
    expect(item?.instruction).toContain("1 record did not read; 2 turns no call could settle");
    expect(item?.instruction).not.toContain("wait for capture");
  });
});

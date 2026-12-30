import { describe, expect, it } from "vitest";

import type { RoomContext } from "../src/room-delivery.js";
import { HeldEnds } from "../src/work-room-held-ends.js";
import type { EndedWorkTurn } from "../src/work-room.js";

const ended = (...answered: string[]): EndedWorkTurn => ({
  end: { kind: "normal" },
  text: "words",
  said: [],
  shown: [],
  background: true,
  startedMs: null,
  answered,
});

describe("the owner's messages a held turn answered (ADR-1085)", () => {
  it("keeps those of every end of the turn until it is judged", () => {
    const held = new HeldEnds();
    const context = {} as RoomContext;
    held.hold("s1", ended("one"), "2026-12-28T00:00:00.000Z", context);
    held.hold("s1", ended("two"), "2026-12-28T00:01:00.000Z", context);
    expect(held.answeredBy("s1", ended())).toEqual(["one", "two"]);
    held.drop("s1");
    expect(held.answeredBy("s1", ended())).toEqual([]);
  });
});

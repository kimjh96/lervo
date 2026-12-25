import { describe, expect, it } from "vitest";

import { lastWorkedWithContinued } from "../src/session-lineage.js";

/** The last of `turns` among the sessions asked about, and what was asked. */
function worked(...turns: string[]) {
  const asked: (readonly string[])[] = [];
  const last = async (sessionIds: readonly string[]) => {
    asked.push(sessionIds);
    return turns.filter((turn) => sessionIds.includes(turn)).at(-1) ?? null;
  };
  return { asked, last };
}

describe("the session that worked last (ADR-0821)", () => {
  it("is the one that continues the session whose turn was last, however many came between", async () => {
    const continued = new Map([
      ["first", "second"],
      ["second", "third"],
    ]);
    for (const last of ["first", "second", "third"])
      expect(
        await lastWorkedWithContinued(["older", "third"], continued, worked("older", last).last),
      ).toBe("third");
  });

  it("is another session once that one worked after the continued session", async () => {
    const { last } = worked("first", "older");
    expect(
      await lastWorkedWithContinued(["older", "second"], new Map([["first", "second"]]), last),
    ).toBe("older");
  });

  it("asks only about the sessions given and those they continue", async () => {
    const { asked, last } = worked("elsewhere");
    const continued = new Map([
      ["elsewhere", "stranger"],
      ["first", "second"],
    ]);
    expect(await lastWorkedWithContinued(["second"], continued, last)).toBeNull();
    expect(await lastWorkedWithContinued(["older"], new Map(), last)).toBeNull();
    expect(asked).toEqual([["second", "first"], ["older"]]);
  });

  it("ends where records name each other in a circle", async () => {
    const circle = new Map([
      ["a", "b"],
      ["b", "a"],
    ]);
    expect(await lastWorkedWithContinued(["a"], circle, worked("b").last)).toBe("a");
  });
});

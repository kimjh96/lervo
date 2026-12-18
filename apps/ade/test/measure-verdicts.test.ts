import { describe, expect, it } from "vitest";

import { verdicts } from "../scripts/measure-verdicts.mjs";

interface Verdict {
  measure: string;
  value: number | null;
  budget: number;
  within: boolean | null;
}

/** The light past-end verdicts for one run's figures. */
function pastEnd(figures: Record<string, number>): Verdict[] {
  return (verdicts([{ scenario: "past-end-light", ...figures }]) as Verdict[]).filter(
    (verdict) => verdict.measure.includes("past") && verdict.measure.includes("light"),
  );
}

const held = {
  upStrayCount: 0,
  upMovingWrites: 0,
  endMovingWrites: 0,
  endFromEndPx: 0.4,
  jumpFromEndPx: -0.6,
};

describe("past-end verdicts", () => {
  it("passes a run that held the row, wrote nothing, and reached the end both ways", () => {
    const found = pastEnd(held);
    expect(found).toHaveLength(4);
    expect(found.every((verdict) => verdict.within === true)).toBe(true);
  });

  it("adds the writes of the read up and the read down", () => {
    const writes = pastEnd({ ...held, endMovingWrites: 1 }).find((verdict) =>
      verdict.measure.startsWith("Scroll writes"),
    );
    expect(writes).toMatchObject({ value: 1, within: false });
  });

  it("judges a jump that lands above the end by its distance", () => {
    const jump = pastEnd({ ...held, jumpFromEndPx: -3 }).find((verdict) =>
      verdict.measure.includes("Jump to latest"),
    );
    expect(jump).toMatchObject({ value: 3, within: false });
  });

  it("reports the writes as unknown when either read's count is missing", () => {
    const { endMovingWrites: _missing, ...partial } = held;
    const writes = pastEnd(partial).find((verdict) => verdict.measure.startsWith("Scroll writes"));
    expect(writes).toMatchObject({ value: null, within: null });
  });
});

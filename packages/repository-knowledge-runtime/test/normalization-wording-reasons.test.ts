import { describe, expect, it } from "vitest";

import { wordingReasons } from "../src/normalization-wording-reasons.js";
import { boundedReviewReasons, MAXIMUM_REASONS } from "../src/parked-source-record.js";

const difference = (index: number, passage = `⟦word ${index}⟧ stays.`) => ({
  operationId: "op",
  passage,
  difference: `Difference ${index}.`,
});

describe("what the next generation is told about dropped words", () => {
  it("keeps what was lost when the passage is longer than a kept reason", () => {
    const [kept] = boundedReviewReasons(
      wordingReasons([difference(1, `⟦${"long passage ".repeat(200)}⟧`)]),
    );
    expect(kept).toMatch(/^Difference 1\. The rewrite left out the words marked ⟦ ⟧ here: "⟦long/u);
  });

  it("gives each difference its own reason while a rejection has room", () => {
    const reasons = wordingReasons(
      Array.from({ length: MAXIMUM_REASONS }, (_, index) => difference(index)),
    );
    expect(reasons).toHaveLength(MAXIMUM_REASONS);
    expect(reasons.at(-1)).toContain(`Difference ${MAXIMUM_REASONS - 1}.`);
  });

  it("counts the differences that have no room", () => {
    const reasons = wordingReasons(
      Array.from({ length: MAXIMUM_REASONS + 2 }, (_, index) => difference(index)),
    );
    expect(boundedReviewReasons(reasons)).toEqual(reasons);
    expect(reasons).toHaveLength(MAXIMUM_REASONS);
    expect(reasons.at(-1)).toContain("in 3 more places");
  });
});

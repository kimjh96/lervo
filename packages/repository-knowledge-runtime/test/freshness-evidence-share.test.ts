import { expect, it } from "vitest";

import { freshnessEvidenceShare } from "../src/freshness-evidence-share.js";

/** What each of `needs` gets when they are read in order and take no more than they need. */
function taken(needs: number[], bytes: number): number[] {
  let left = bytes;
  return needs.map((need, index) => {
    const got = Math.min(need, freshnessEvidenceShare(need, needs.slice(index + 1), left));
    left -= got;
    return got;
  });
}

it("gives every item all it needs while they fit together, however uneven", () => {
  expect(taken([57, 2, 1, 4], 64)).toEqual([57, 2, 1, 4]);
  expect(taken([1, 4, 57, 2], 64)).toEqual([1, 4, 57, 2]);
});

it("cuts only the largest, to one level, when they do not fit", () => {
  expect(taken([100, 10, 100, 4], 64)).toEqual([25, 10, 25, 4]);
  expect(taken([4, 100, 10, 100], 64)).toEqual([4, 25, 10, 25]);
});

it("leaves what the others need when one asks for less than is free, and never less than nothing", () => {
  expect(freshnessEvidenceShare(1, [10], 64)).toBe(54);
  expect(freshnessEvidenceShare(5, [10], 0)).toBe(0);
});

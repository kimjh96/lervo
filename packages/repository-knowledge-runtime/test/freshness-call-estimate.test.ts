import { describe, expect, it } from "vitest";

import { freshnessEstimatedCallTokens } from "../src/freshness-call-estimate.js";

/**
 * The 44 Claude freshness generation calls measured on 2026-12-07 (ADR-0756): request bytes as
 * `freshnessGenerationRequestBytes` counts them, and the `totalTokens` their usage record reports.
 */
const OBSERVED: ReadonlyArray<readonly [bytes: number, tokens: number]> = [
  [25_869, 12_683],
  [42_626, 22_156],
  [28_443, 13_400],
  [52_094, 23_353],
  [31_721, 18_411],
  [24_064, 13_673],
  [16_507, 9_412],
  [31_721, 18_416],
  [45_236, 20_747],
  [36_415, 17_135],
  [36_058, 16_752],
  [30_472, 13_477],
  [29_661, 15_670],
  [62_449, 30_584],
  [36_415, 17_124],
  [40_725, 16_962],
  [18_657, 10_975],
  [47_948, 21_829],
  [11_458, 6_876],
  [62_449, 30_160],
  [34_220, 18_683],
  [23_138, 12_793],
  [14_812, 8_719],
  [29_661, 15_923],
  [11_458, 6_991],
  [22_764, 11_944],
  [11_493, 6_804],
  [47_084, 24_704],
  [36_415, 17_097],
  [36_415, 17_122],
  [11_207, 6_581],
  [70_258, 26_267],
  [70_258, 26_214],
  [33_659, 16_689],
  [27_635, 15_843],
  [24_811, 11_921],
  [26_427, 12_649],
  [63_522, 22_710],
  [27_032, 13_276],
  [27_199, 13_285],
  [27_349, 13_348],
  [29_727, 14_622],
  [14_313, 8_490],
  [14_313, 8_442],
];

describe("freshness call estimate (ADR-0756)", () => {
  it("covers every measured call, which bytes / 4 underestimated", () => {
    expect(OBSERVED).toHaveLength(44);
    for (const [bytes, tokens] of OBSERVED) {
      expect(freshnessEstimatedCallTokens(bytes)).toBeGreaterThanOrEqual(tokens);
      expect(Math.ceil(bytes / 4)).toBeLessThan(tokens);
    }
    // The closest call: 62,449 request bytes charged 30,584 tokens.
    expect(freshnessEstimatedCallTokens(62_449)).toBe(30_919);
  });

  it("charges the fixed part of a call even for an empty request", () => {
    expect(freshnessEstimatedCallTokens(0)).toBe(7_500);
    expect(freshnessEstimatedCallTokens(4_000)).toBe(9_000);
  });
});

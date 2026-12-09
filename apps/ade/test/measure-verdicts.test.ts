import { describe, expect, it } from "vitest";

// @ts-expect-error The measurement driver is a plain script without type declarations.
import { failedVerdicts } from "../scripts/measure-verdicts.mjs";

const verdict = (scenario: string, within: boolean | null) => ({
  scenario,
  measure: scenario,
  within,
});

describe("the interface harness's failing verdicts", () => {
  it("fails a figure over its budget", () => {
    expect(failedVerdicts([verdict("openings-light", false)], new Set(["openings-light"]))).toEqual(
      [verdict("openings-light", false)],
    );
  });

  it("fails a figure its scenario ran without measuring", () => {
    expect(failedVerdicts([verdict("openings-dark", null)], new Set(["openings-dark"]))).toEqual([
      verdict("openings-dark", null),
    ]);
  });

  it("passes a figure within budget and judges nothing a run left out", () => {
    expect(
      failedVerdicts(
        [verdict("openings-light", true), verdict("cold-start", null)],
        new Set(["openings-light"]),
      ),
    ).toEqual([]);
  });
});

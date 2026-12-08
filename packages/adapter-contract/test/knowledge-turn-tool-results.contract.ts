import { describe, expect, it } from "vitest";

import type { KnowledgeDeliveryReading } from "../src/index.js";

/**
 * The common suite of a provider's `turnToolResults` (ADR-0761), given transcript lines in the
 * provider's own format: a call that ran and printed `ranOutput`, then a call a hook refused.
 */
export function describeKnowledgeTurnToolResultsContract(
  provider: string,
  reading: KnowledgeDeliveryReading,
  transcript: {
    lines: readonly string[];
    ranTool: string;
    ranOutput: string;
    refusedTool: string;
  },
): void {
  describe(`${provider} turn tool results contract`, () => {
    it("returns each call with its output, in order, and marks a refused call as not run", () => {
      const results = reading.turnToolResults!(transcript.lines);
      expect(results.map((result) => [result.toolName, result.ran])).toEqual([
        [transcript.ranTool, true],
        [transcript.refusedTool, false],
      ]);
      expect(results[0]!.output).toContain(transcript.ranOutput);
    });

    it("reads nothing from lines that do not parse, and nothing from no lines", () => {
      expect(reading.turnToolResults!(["{not json", ""])).toEqual([]);
      expect(reading.turnToolResults!([])).toEqual([]);
    });
  });
}

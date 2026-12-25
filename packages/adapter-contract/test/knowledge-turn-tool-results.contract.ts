import { describe, expect, it } from "vitest";

import type { KnowledgeDeliveryReading } from "../src/index.js";

/**
 * The common suite of a provider's `turnToolResultReader` (ADR-0761), given transcript lines in
 * the provider's own format: a call that ran and printed `ranOutput`, then a call a hook refused.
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
  const whole = (lines: readonly string[]) => reading.turnToolResultReader!()(lines);

  describe(`${provider} turn tool results contract`, () => {
    it("returns each call with its output, in order, and marks a refused call as not run", () => {
      const results = whole(transcript.lines);
      expect(results.map((result) => [result.toolName, result.ran])).toEqual([
        [transcript.ranTool, true],
        [transcript.refusedTool, false],
      ]);
      expect(results[0]!.output).toContain(transcript.ranOutput);
    });

    it("returns the same results in the same order for any split of the lines (ADR-0852)", () => {
      const expected = whole(transcript.lines);
      for (let at = 0; at <= transcript.lines.length; at += 1) {
        const next = reading.turnToolResultReader!();
        const parts = [...next(transcript.lines.slice(0, at)), ...next(transcript.lines.slice(at))];
        expect(parts, `split at line ${at}`).toEqual(expected);
      }
      const next = reading.turnToolResultReader!();
      expect(transcript.lines.flatMap((line) => next([line]))).toEqual(expected);
    });

    it("reads nothing from lines that do not parse, and nothing from no lines", () => {
      expect(whole(["{not json", ""])).toEqual([]);
      expect(whole([])).toEqual([]);
    });
  });
}

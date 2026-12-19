import { describe, expect, it } from "vitest";

import type { KnowledgeDeliveryReading } from "../src/index.js";

/**
 * The common suite of a provider's `turnMessages` (ADR-0738, ADR-0852), given transcript lines in
 * the provider's own format: two agent messages around one tool call, and the tool's output.
 */
export function describeKnowledgeTurnMessagesContract(
  provider: string,
  reading: KnowledgeDeliveryReading,
  transcript: {
    lines: readonly string[];
    firstMessage: string;
    toolName: string;
    lastMessage: string;
    /** Text that only the tool's output holds. */
    toolOutput: string;
  },
): void {
  describe(`${provider} turn messages contract`, () => {
    it("returns the agent's messages and tool calls in order, never tool output", () => {
      const entries = reading.turnMessages!(transcript.lines);
      expect(entries.map((entry) => entry.kind)).toEqual(["text", "tool", "text"]);
      expect(entries[0]).toEqual({ kind: "text", text: transcript.firstMessage });
      expect(entries[1]).toMatchObject({ kind: "tool", toolName: transcript.toolName });
      expect(entries[2]).toEqual({ kind: "text", text: transcript.lastMessage });
      expect(JSON.stringify(entries)).not.toContain(transcript.toolOutput);
    });

    it("gives the same tool entries when the lines come in parts, so a stretch can be chunked", () => {
      const tools = (lines: readonly string[]) =>
        reading.turnMessages!(lines).filter((entry) => entry.kind === "tool");
      const whole = tools(transcript.lines);
      expect(whole).not.toEqual([]);
      for (let split = 0; split <= transcript.lines.length; split += 1)
        expect([
          ...tools(transcript.lines.slice(0, split)),
          ...tools(transcript.lines.slice(split)),
        ]).toEqual(whole);
    });

    it("reads nothing from lines that do not parse, and nothing from no lines", () => {
      expect(reading.turnMessages!(["{not json", ""])).toEqual([]);
      expect(reading.turnMessages!([])).toEqual([]);
    });
  });
}

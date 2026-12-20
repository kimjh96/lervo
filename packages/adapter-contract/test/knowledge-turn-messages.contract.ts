import { describe, expect, it } from "vitest";

import type { KnowledgeDeliveryReading } from "../src/index.js";

/**
 * The common suite of a provider's `turnMessages` (ADR-0738), given transcript lines in the
 * provider's own format: two agent messages around one tool call, and the tool's output.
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
      expect(entries[0]).toMatchObject({ kind: "text", text: transcript.firstMessage });
      expect(entries[1]).toMatchObject({ kind: "tool", toolName: transcript.toolName });
      expect(entries[2]).toMatchObject({ kind: "text", text: transcript.lastMessage });
      expect(JSON.stringify(entries)).not.toContain(transcript.toolOutput);
    });

    it("names the line each entry starts on, in order (ADR-0854)", () => {
      const entries = reading.turnMessages!(transcript.lines);
      const lines = entries.map((entry) => entry.line);
      expect(lines).toEqual([...lines].sort((left, right) => left - right));
      expect(transcript.lines[lines[0]!]).toContain(transcript.firstMessage);
      expect(transcript.lines[lines[1]!]).toContain(transcript.toolName);
      expect(transcript.lines[lines[2]!]).toContain(transcript.lastMessage);
      // Lines before the stretch read move every entry by as many lines.
      expect(
        reading.turnMessages!(["", "{not json", ...transcript.lines]).map((e) => e.line),
      ).toEqual(lines.map((line) => line + 2));
    });

    it("reads nothing from lines that do not parse, and nothing from no lines", () => {
      expect(reading.turnMessages!(["{not json", ""])).toEqual([]);
      expect(reading.turnMessages!([])).toEqual([]);
    });
  });
}

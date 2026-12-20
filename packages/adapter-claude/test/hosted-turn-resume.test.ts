import { resumesTurns } from "@lervo/adapter-contract";
import { describe, expect, it } from "vitest";

import { ClaudeHostedStreamDecoder } from "../src/index.js";

function bytes(lines: readonly object[]): Uint8Array {
  return new TextEncoder().encode(lines.map((line) => `${JSON.stringify(line)}\n`).join(""));
}

const text = (value: string) => ({ type: "text", text: value });
const wholeMessage = (value: string) => ({
  type: "assistant",
  message: { content: [text(value)] },
});
const streamed = (value: string) => [
  { type: "stream_event", event: { type: "message_start" } },
  {
    type: "stream_event",
    event: { type: "content_block_start", index: 0, content_block: text("") },
  },
  {
    type: "stream_event",
    event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: value } },
  },
  { type: "stream_event", event: { type: "content_block_stop", index: 0 } },
];

/** A decoder the session host opened inside a running turn, after a replaced core (pli_394cf43f). */
function resumed(): ClaudeHostedStreamDecoder {
  const decoder = new ClaudeHostedStreamDecoder(() => 5);
  expect(resumesTurns(decoder)).toBe(true);
  decoder.resumeTurn();
  return decoder;
}

describe("a Claude Code decoder opened inside a running turn", () => {
  it("stops the turn on request", () => {
    const { input } = resumed().interrupt();
    expect(JSON.parse(new TextDecoder().decode(input))).toMatchObject({
      type: "control_request",
      request: { subtype: "interrupt" },
    });
  });

  it("does not start the turn again or show twice a message that streamed before the move", () => {
    const decoder = resumed();
    // The text streamed on the replaced core; the whole copy arrives after the move.
    expect(decoder.output(bytes([wholeMessage("Done before the move.")]))).toEqual([]);
    // The next message streams on this decoder: it shows, and no second turn starts.
    const next = decoder.output(bytes([...streamed("After."), wholeMessage("After.")]));
    expect(next).not.toContainEqual({ kind: "status", event: "turn_started" });
    expect(next).toContainEqual({ kind: "delta", text: "After." });
    expect(next.filter((event) => event.kind === "item")).toEqual([]);
    expect(decoder.output(bytes([{ type: "result", subtype: "success" }]))).toContainEqual({
      kind: "status",
      event: "turn_finished",
    });
  });
});

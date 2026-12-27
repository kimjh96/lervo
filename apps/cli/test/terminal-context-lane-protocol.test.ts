import { describe, expect, it } from "vitest";

import {
  parseTerminalContextLaneMessage,
  terminalContextTimedMessage,
} from "../src/terminal-context-lane-protocol.js";

const STAGES = {
  handler: "claim",
  runMicroseconds: 6_000,
  cpuMicroseconds: 5_000,
  namedMicroseconds: 4_000,
  steps: { write_intent: [1, 4_000, 3_000] },
} as const;

describe("terminal context lane protocol", () => {
  it("reads every message a lane sends", () => {
    expect(parseTerminalContextLaneMessage({ type: "ready" })).toEqual({ type: "ready" });
    expect(parseTerminalContextLaneMessage({ type: "idle" })).toEqual({ type: "idle" });
    expect(parseTerminalContextLaneMessage({ type: "received", id: 3 })).toEqual({
      type: "received",
      id: 3,
    });
    expect(parseTerminalContextLaneMessage({ type: "served", kind: "tool" })).toEqual({
      type: "served",
      kind: "tool",
    });
    expect(
      parseTerminalContextLaneMessage({ type: "served", kind: "stop", launcher: "codex" }),
    ).toEqual({ type: "served", kind: "stop", launcher: "codex" });
    expect(
      parseTerminalContextLaneMessage({ type: "timed", kind: "prompt", milliseconds: 41 }),
    ).toEqual({ type: "timed", kind: "prompt", milliseconds: 41 });
    expect(
      parseTerminalContextLaneMessage({ type: "timed", kind: "prompt", milliseconds: null }),
    ).toEqual({ type: "timed", kind: "prompt", milliseconds: null });
    expect(
      parseTerminalContextLaneMessage({
        type: "timed",
        kind: "tool",
        milliseconds: 41,
        clientMilliseconds: 30,
      }),
    ).toEqual({ type: "timed", kind: "tool", milliseconds: 41, clientMilliseconds: 30 });
    // With an answer, the hook's run: the rest of the server's part is the wait before it.
    expect(
      parseTerminalContextLaneMessage({
        type: "timed",
        kind: "tool",
        milliseconds: 41,
        clientMilliseconds: 30,
        runMilliseconds: 6,
      }),
    ).toEqual({
      type: "timed",
      kind: "tool",
      milliseconds: 41,
      clientMilliseconds: 30,
      runMilliseconds: 6,
    });
    // A lane's own message carries the run it timed, so the server counts it (Orin on #1914).
    expect(parseTerminalContextLaneMessage(terminalContextTimedMessage("tool", 41, 30, 6))).toEqual(
      {
        type: "timed",
        kind: "tool",
        milliseconds: 41,
        clientMilliseconds: 30,
        runMilliseconds: 6,
      },
    );
    // Where that run went, from a lane's own message.
    expect(
      parseTerminalContextLaneMessage(terminalContextTimedMessage("tool", 41, 30, 6, STAGES)),
    ).toEqual({
      type: "timed",
      kind: "tool",
      milliseconds: 41,
      clientMilliseconds: 30,
      runMilliseconds: 6,
      stages: STAGES,
    });
    // What a lane holds at a busy decline (ADR-0816), or nothing.
    expect(
      parseTerminalContextLaneMessage({
        type: "holding",
        query: 2,
        report: { phase: "records", work: ["claim_record"] },
      }),
    ).toEqual({ type: "holding", query: 2, report: { phase: "records", work: ["claim_record"] } });
    expect(parseTerminalContextLaneMessage({ type: "holding", query: 3, report: null })).toEqual({
      type: "holding",
      query: 3,
      report: null,
    });
  });

  it("reads nothing it does not know, so a malformed message changes no lane", () => {
    for (const value of [
      null,
      "ready",
      { type: "received" },
      { type: "received", id: "3" },
      { type: "served", kind: "unknown" },
      { type: "served" },
      { type: "timed", kind: "tool" },
      { type: "timed", kind: "tool", milliseconds: "41" },
      { type: "timed", kind: "tool", milliseconds: 41, clientMilliseconds: "30" },
      { type: "timed", kind: "tool", milliseconds: null, clientMilliseconds: 30 },
      {
        type: "timed",
        kind: "tool",
        milliseconds: 41,
        clientMilliseconds: 30,
        runMilliseconds: "6",
      },
      { type: "timed", kind: "tool", milliseconds: 41, runMilliseconds: 6 },
      { type: "timed", kind: "tool", milliseconds: null, runMilliseconds: 6 },
      { type: "timed", kind: "tool", milliseconds: 41, clientMilliseconds: 30, stages: STAGES },
      { type: "timed", kind: "tool", milliseconds: null, stages: STAGES },
      {
        type: "timed",
        kind: "tool",
        milliseconds: 41,
        clientMilliseconds: 30,
        runMilliseconds: 6,
        stages: { ...STAGES, steps: { "/tmp/path": [1, 1, 1] } },
      },
      { type: "finish", kind: "tool" },
      { type: "holding", report: null },
      { type: "holding", query: 1 },
      { type: "holding", query: 1, report: { phase: "lunch", work: [] } },
      { type: "holding", query: 1, report: { phase: "hook", work: ["/tmp/path"] } },
    ])
      expect(parseTerminalContextLaneMessage(value)).toBeNull();
  });
});

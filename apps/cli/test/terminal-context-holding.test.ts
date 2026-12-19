import { expect, it } from "vitest";

import {
  TERMINAL_CONTEXT_SERVER_LANE,
  terminalContextDeclineSlots,
  terminalContextPhaseReport,
  type TerminalContextHolding,
  type TerminalContextLaneSlot,
} from "../src/terminal-context-holding.js";

const lanes: TerminalContextLaneSlot[] = [
  { lane: 2, state: "loading" },
  {
    lane: 3,
    state: "holding",
    holding: { kind: "stop", heldMilliseconds: 40, phase: "hook", work: ["hook"] },
  },
];

it("puts the server's own slot first, as lane 1, holding what it serves (ADR-0816)", () => {
  const own: TerminalContextHolding = {
    kind: "prompt",
    heldMilliseconds: 12,
    phase: "records",
    work: ["claim_record"],
  };
  expect(TERMINAL_CONTEXT_SERVER_LANE).toBe(1);
  expect(terminalContextDeclineSlots(own, lanes)).toEqual([
    { lane: 1, state: "holding", holding: own },
    ...lanes,
  ]);
});

it("counts the server free when it serves nothing itself", () => {
  expect(terminalContextDeclineSlots(null, lanes)).toEqual([{ lane: 1, state: "free" }, ...lanes]);
});

it("reads unnamed work as unknown, and anything else malformed as no report", () => {
  expect(terminalContextPhaseReport({ phase: "after_drain", work: null })).toEqual({
    phase: "after_drain",
    work: null,
  });
  expect(terminalContextPhaseReport({ phase: "records", work: ["claim_record"] })).toEqual({
    phase: "records",
    work: ["claim_record"],
  });
  expect(terminalContextPhaseReport({ phase: "records" })).toBeNull();
  expect(terminalContextPhaseReport({ phase: "records", work: ["/private/path"] })).toBeNull();
  expect(terminalContextPhaseReport({ phase: "draining", work: [] })).toBeNull();
});

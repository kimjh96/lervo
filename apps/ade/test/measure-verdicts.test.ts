import { describe, expect, it } from "vitest";

// @ts-expect-error The harness's judgement is a plain build script without type declarations.
import { comparisons, GATED_MEASURES, verdicts } from "../scripts/measure-verdicts.mjs";

interface Verdict {
  readonly measure: string;
  readonly value: number | null;
  readonly within: boolean | null;
}

/** One result of every scenario a verdict reads, each within its budget. */
const finished = [
  { scenario: "cold-start", coldStartMs: 1 },
  { scenario: "idle-unfocused", windowFocused: true, focused: "body", cpuPercent: 0 },
  {
    scenario: "idle-visible",
    windowFocused: true,
    focused: "textarea",
    domChangesIn10s: 0,
    runningAnimations: 0,
    cpuPercent: 0,
  },
  { scenario: "idle-hidden", cpuPercent: 0 },
  { scenario: "conversation", firstPaintMs: 1, frameMaxMs: 1 },
  { scenario: "busy-conversation", memoryGrowthMb: -67 },
  { scenario: "growing-reply", memoryOpeningMb: 190, memoryHighestMb: 159 },
  { scenario: "long-conversation-light", problemCount: 0 },
  { scenario: "long-conversation-dark", problemCount: 0 },
  { scenario: "streaming", deltaToPageP95Ms: 1, deltaToScreenP95Ms: 1, trailMaxMs: 1 },
  { scenario: "keystroke", echoP95Ms: 1 },
];

describe("the interface harness's verdicts", () => {
  it("judges every measure of the scenarios that finished", () => {
    const judged: Verdict[] = verdicts(finished);
    expect(judged.filter(({ within }) => within !== true)).toEqual([]);
  });

  it("leaves every measure unknown when its scenario stopped, whatever it had read (pli_f6818afb)", () => {
    const stopped = finished.map((result) => ({ ...result, error: "measure_wait_timeout" }));
    const judged: Verdict[] = verdicts(stopped);
    expect(judged.filter(({ value, within }) => value !== null || within !== null)).toEqual([]);
    expect(comparisons(stopped).focusedStartScreenCpuPercent).toBeNull();
  });

  it.each([
    ["a long reply grow (pli_2e6bc861)", GATED_MEASURES.growingReply, "memoryHighestMb", 200],
    [
      "a long conversation open (pli_6a41303f)",
      GATED_MEASURES.openingMemory,
      "memoryOpeningMb",
      270,
    ],
  ])("lets %s up to its limit and refuses the first level above", (_, gated, field, limit) => {
    const within = (level: number) =>
      (verdicts([{ scenario: "growing-reply", [field]: level }]) as Verdict[]).find(
        ({ measure }) => measure === gated,
      )?.within;
    expect([within(limit), within(limit + 1)]).toEqual([true, false]);
  });

  it("still judges the scenarios beside one that stopped", () => {
    const judged: Verdict[] = verdicts(
      finished.map((result) =>
        result.scenario === "busy-conversation"
          ? { ...result, error: "measure_message_not_shown" }
          : result,
      ),
    );
    expect(judged.filter(({ within }) => within === null).map(({ measure }) => measure)).toEqual([
      "Memory grown while rows arrive in 100,000 items (MB)",
    ]);
  });
});

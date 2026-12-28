import { describe, expect, it } from "vitest";

// @ts-expect-error The gate is a plain build script without type declarations.
import { GATE_SCENARIOS, judgeRealApp } from "../scripts/real-app-gate.mjs";
// @ts-expect-error The harness's judgement is a plain build script without type declarations.
import { GATED_MEASURES, verdicts } from "../scripts/measure-verdicts.mjs";

/** One result of each scenario the gate runs, each within its budget. */
const light = { scenario: "long-conversation-light", problemCount: 0, problems: "" };
const dark = { scenario: "long-conversation-dark", problemCount: 0, problems: "" };
const reply = { scenario: "growing-reply", memoryOpeningMb: 190, memoryHighestMb: 159 };

/** The report `measure-webview.mjs` prints for these results. */
const reportOf = (...results: readonly object[]) => ({ results, verdicts: verdicts(results) });

describe("the ADE release gate's real-app check (pli_27453b6f)", () => {
  it("runs the long conversation, light and dark, and the reply that grows in it", () => {
    expect(GATE_SCENARIOS).toEqual([
      "long-conversation-light",
      "long-conversation-dark",
      "growing-reply",
    ]);
  });

  it("passes only when every scenario ran and stayed within its budget", () => {
    expect(judgeRealApp(reportOf(light, dark, reply)).passed).toBe(true);
  });

  it("fails and names a miss, such as a log that stays put, as in 0.22.1", () => {
    const problems = "log stays at 0 px; reply card took no typing";
    const judged = judgeRealApp(reportOf({ ...light, problemCount: 2, problems }, dark, reply));
    expect(judged.passed).toBe(false);
    expect(judged.lines).toContain(`long-conversation-light: ${problems}`);
  });

  it("fails an app whose memory goes over its ceiling while a reply grows (pli_2e6bc861)", () => {
    // The figure the scenario read on 2026-12-28 before each block was a layer of its own.
    const judged = judgeRealApp(reportOf(light, dark, { ...reply, memoryHighestMb: 398 }));
    expect(judged.passed).toBe(false);
    expect(judged.lines).toContain(`${GATED_MEASURES.growingReply}: 398 (at most 200)`);
  });

  it("fails an app whose memory goes over its ceiling while a conversation opens (pli_6a41303f)", () => {
    // The lowest of 6 readings on 2026-12-28 while the window and its main area faded as pictures.
    const judged = judgeRealApp(reportOf(light, dark, { ...reply, memoryOpeningMb: 285 }));
    expect(judged.passed).toBe(false);
    expect(judged.lines).toContain(`${GATED_MEASURES.openingMemory}: 285 (at most 270)`);
    expect(judged.lines).toContain(`${GATED_MEASURES.growingReply}: 159 (at most 200)`);
  });

  it.each([
    [GATED_MEASURES.growingReply, "memoryHighestMb"],
    [GATED_MEASURES.openingMemory, "memoryOpeningMb"],
  ])("fails when %s was not measured, with or without a result", (measure, field) => {
    const unread = reportOf(light, dark, { ...reply, [field]: null });
    for (const report of [unread, reportOf(light, dark)]) {
      const judged = judgeRealApp(report);
      expect(judged.passed).toBe(false);
      expect(judged.lines).toContain(`${measure}: not measured`);
    }
  });

  it("fails when a scenario did not run or the measurement printed nothing", () => {
    expect(judgeRealApp(reportOf(light, reply)).passed).toBe(false);
    expect(judgeRealApp({ results: [light, dark, reply], verdicts: [] }).passed).toBe(false);
    expect(judgeRealApp(null)).toMatchObject({ passed: false });
  });

  it.each([
    ["could not measure (pli_81946501)", "host_connect_failed"],
    ["never shows its window", "measure_window_hidden: 2104 ms"],
  ])("prints the error of a scenario that %s, whatever the others found", (_, error) => {
    const judged = judgeRealApp(
      reportOf({ scenario: "long-conversation-light", error }, dark, reply),
    );
    expect(judged.passed).toBe(false);
    expect(judged.lines).toContain(`long-conversation-light: ${error}`);
  });
});

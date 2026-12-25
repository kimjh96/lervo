import { describe, expect, it } from "vitest";

// @ts-expect-error The gate is a plain build script without type declarations.
import { GATE_SCENARIOS, judgeRealApp } from "../scripts/real-app-gate.mjs";

const verdict = (theme: "light" | "dark", value: number | null) => ({
  measure: `Long conversation out of place, ${theme} (misses)`,
  value,
  budget: 0,
  within: typeof value === "number" ? value <= 0 : null,
});

describe("the ADE release gate's real-app check (pli_27453b6f)", () => {
  it("runs both long-conversation scenarios, light and dark", () => {
    expect(GATE_SCENARIOS).toEqual(["long-conversation-light", "long-conversation-dark"]);
  });

  it("passes only when both scenarios ran and found no miss", () => {
    const report = {
      results: [
        { scenario: "long-conversation-light", problemCount: 0, problems: "" },
        { scenario: "long-conversation-dark", problemCount: 0, problems: "" },
      ],
      verdicts: [verdict("light", 0), verdict("dark", 0)],
    };
    expect(judgeRealApp(report).passed).toBe(true);
  });

  it("fails and names a miss, such as a log that stays put, as in 0.22.1", () => {
    const report = {
      results: [
        {
          scenario: "long-conversation-light",
          problemCount: 2,
          problems: "log stays at 0 px; reply card took no typing",
        },
        { scenario: "long-conversation-dark", problemCount: 0, problems: "" },
      ],
      verdicts: [verdict("light", 2), verdict("dark", 0)],
    };
    const judged = judgeRealApp(report);
    expect(judged.passed).toBe(false);
    expect(judged.lines).toContain(
      "long-conversation-light: log stays at 0 px; reply card took no typing",
    );
  });

  it("fails when a scenario did not run or the measurement printed nothing", () => {
    expect(judgeRealApp({ results: [], verdicts: [verdict("light", 0)] }).passed).toBe(false);
    const unmeasured = { results: [], verdicts: [verdict("light", 0), verdict("dark", null)] };
    expect(judgeRealApp(unmeasured).passed).toBe(false);
    expect(judgeRealApp(null)).toMatchObject({ passed: false });
  });

  it("prints the error of a scenario that could not measure (pli_81946501)", () => {
    const judged = judgeRealApp({
      results: [
        { scenario: "long-conversation-light", error: "host_connect_failed" },
        { scenario: "long-conversation-dark", problemCount: 0, problems: "" },
      ],
      verdicts: [verdict("light", null), verdict("dark", 0)],
    });
    expect(judged.passed).toBe(false);
    expect(judged.lines).toContain("long-conversation-light: host_connect_failed");
  });

  it("fails an app that never shows its window, whatever the other scenario found", () => {
    const judged = judgeRealApp({
      results: [
        { scenario: "long-conversation-light", error: "measure_window_hidden: 2104 ms" },
        { scenario: "long-conversation-dark", problemCount: 0, problems: "" },
      ],
      verdicts: [verdict("light", null), verdict("dark", 0)],
    });
    expect(judged.passed).toBe(false);
    expect(judged.lines).toContain("long-conversation-light: measure_window_hidden: 2104 ms");
  });
});

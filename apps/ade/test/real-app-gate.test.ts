import { afterEach, describe, expect, it, vi } from "vitest";

// @ts-expect-error The gate is a plain build script without type declarations.
import { GATE_SCENARIOS, judgeCovered, judgeRealApp } from "../scripts/real-app-gate.mjs";
// @ts-expect-error The probe is a plain build script without type declarations.
import { windowSeen } from "../scripts/window-seen.mjs";
import { watchCovered } from "../src/platform/measure/covered";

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
    expect(judgeRealApp(report).outcome).toBe("passed");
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
    expect(judged.outcome).toBe("failed");
    expect(judged.lines).toContain(
      "long-conversation-light: log stays at 0 px; reply card took no typing",
    );
  });

  it("fails when a scenario did not run or the measurement printed nothing", () => {
    expect(judgeRealApp({ results: [], verdicts: [verdict("light", 0)] }).outcome).toBe("failed");
    const unmeasured = { results: [], verdicts: [verdict("light", 0), verdict("dark", null)] };
    expect(judgeRealApp(unmeasured).outcome).toBe("failed");
    expect(judgeRealApp(null)).toMatchObject({ outcome: "failed" });
  });

  it("prints the error of a scenario that could not measure (pli_81946501)", () => {
    const judged = judgeRealApp({
      results: [
        { scenario: "long-conversation-light", error: "host_connect_failed" },
        { scenario: "long-conversation-dark", problemCount: 0, problems: "" },
      ],
      verdicts: [verdict("light", null), verdict("dark", 0)],
    });
    expect(judged.outcome).toBe("failed");
    expect(judged.lines).toContain("long-conversation-light: host_connect_failed");
  });
});

describe("a covered screen, told apart from a broken app (pli_81946501)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  /** The error a scenario reports when its window stays covered, from the watch that makes it. */
  async function coveredError() {
    vi.useFakeTimers();
    vi.stubGlobal(
      "document",
      Object.assign(new EventTarget(), { visibilityState: "hidden" as DocumentVisibilityState }),
    );
    const failed = watchCovered("long-conversation-light")?.covered.catch(
      (error: unknown) => (error as Error).message,
    );
    vi.advanceTimersByTime(2000);
    return failed;
  }

  it("is covered when a covered window is all that kept a scenario from passing", async () => {
    const error = await coveredError();
    const judged = judgeRealApp({
      results: [
        { scenario: "long-conversation-light", error },
        { scenario: "long-conversation-dark", problemCount: 0, problems: "" },
      ],
      verdicts: [verdict("light", null), verdict("dark", 0)],
    });
    expect(judged.outcome).toBe("covered");
    expect(judged.lines).toContain(`long-conversation-light: ${String(error)}`);
  });

  it("is failed when the other scenario found a miss, however covered the first was", async () => {
    const judged = judgeRealApp({
      results: [
        { scenario: "long-conversation-light", error: await coveredError() },
        { scenario: "long-conversation-dark", problemCount: 1, problems: "log stays at 0 px" },
      ],
      verdicts: [verdict("light", null), verdict("dark", 1)],
    });
    expect(judged.outcome).toBe("failed");
  });

  it("blames the screen only when it covers the check's own window too", () => {
    expect(judgeCovered({ state: "covered" })).toMatchObject({ outcome: "covered" });
  });

  it("fails an app whose window nobody saw on a screen that shows one", () => {
    const judged = judgeCovered({ state: "seen" });
    expect(judged.outcome).toBe("failed");
    expect(judged.line).toContain("The app may not show its window");
  });

  it("fails without blaming either when the screen could not be asked again", () => {
    const judged = judgeCovered({ state: "unknown", why: "osascript timed out" });
    expect(judged.outcome).toBe("failed");
    expect(judged.line).toContain("is unknown: osascript timed out");
  });

  it("asks for a window of the ADE's own size, and takes only the answers it knows", () => {
    const sizes: unknown[] = [];
    const answer = (text: string) => (size: unknown) => {
      sizes.push(size);
      return text;
    };
    expect(windowSeen(answer("seen\n"))).toEqual({ state: "seen" });
    expect(windowSeen(answer("covered\n"))).toEqual({ state: "covered" });
    expect(windowSeen(answer(""))).toMatchObject({ state: "unknown" });
    expect(sizes[0]).toEqual({ width: 1280, height: 800 });
  });

  it("says it does not know when macOS could not be asked", () => {
    const refused = () => {
      throw new Error("osascript timed out");
    };
    expect(windowSeen(refused)).toEqual({ state: "unknown", why: "osascript timed out" });
  });
});

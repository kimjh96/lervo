import { describe, expect, it } from "vitest";

import {
  agentMemoryDormancyText,
  agentMemoryGroundNames,
  agentMemoryGroundWork,
  parseAgentMemoryGroundResponse,
  type AgentMemoryEntry,
  type AgentMemoryGroundMaterial,
} from "../src/index.js";

const done = `pli_${"d".repeat(24)}`;
const open = `pli_${"0".repeat(24)}`;

const material: AgentMemoryGroundMaterial = {
  lesson: { kind: "result", subject: "cache/order", writtenAt: "2026-12-01T00:00:00Z", text: "…" },
  work: [
    { id: done, state: "done", title: "Order the cache", finishedWhen: "It is ordered" },
    { id: open, state: "open", title: "Measure the cache", finishedWhen: "It is measured" },
  ],
  files: [
    {
      path: "src/cache.ts",
      exists: true,
      changesSince: ["2026-12-02 fix(cache): drop the newest entry first"],
      linesNow: ["export function dropNewest() {", "  return entries.pop();", "…", "}"],
    },
  ],
};

const answer = (verdict: string, shownIn = "", quote = "") => ({
  schemaVersion: 1,
  usefulPart: "",
  why: "",
  shownIn,
  quote,
  verdict,
});
const read = (value: unknown) => parseAgentMemoryGroundResponse(value, material);

describe("a judgment of an entry's ground (ADR-1071)", () => {
  it("takes evidence only when the material holds it", () => {
    const words = "drop the newest entry first";
    expect(read(answer("changed", "src/cache.ts", words))).toEqual({
      verdict: "changed",
      shown: { in: "src/cache.ts", quote: words },
    });
    // Over two shown lines, and with other white space than the file's.
    expect(
      read(answer("changed", "src/cache.ts", "dropNewest() {\n return entries.pop();")),
    ).toEqual({
      verdict: "changed",
      shown: { in: "src/cache.ts", quote: "dropNewest() { return entries.pop();" },
    });
    expect(read(answer("over", done))).toEqual({ verdict: "over", shown: { in: done, quote: "" } });
    for (const [shownIn, quote] of [
      ["src/cache.ts", "drop the oldest entry first"],
      ["src/cache.ts", ""],
      ["src/cache.ts", "return"],
      ["src/other.ts", words],
      ["", words],
      [open, ""],
      [`pli_${"9".repeat(24)}`, ""],
    ] as const)
      expect(read(answer("over", shownIn, quote))).toEqual({ verdict: "unproven" });
  });

  it("takes keep and unsure as they are, and guesses nothing from another answer", () => {
    expect(read(answer("keep"))).toEqual({ verdict: "keep" });
    expect(read(answer("unsure"))).toEqual({ verdict: "unsure" });
    for (const value of [
      null,
      "changed",
      answer("gone"),
      { ...answer("keep"), schemaVersion: 2 },
      { ...answer("changed", done), quote: 1 },
      { ...answer("changed"), shownIn: undefined },
    ])
      expect(() => read(value)).toThrow(TypeError);
  });

  it("finds the names of code and the work records an entry's text uses, in any language", () => {
    const text = `restBeforeNextCall은 agent-memory-canon.ts에서 PASS_LIMIT를 봐요. Again a word. (${done}, pli_12345678)`;
    expect(agentMemoryGroundNames(text)).toEqual([
      "PASS_LIMIT",
      "agent-memory-canon.ts",
      "restBeforeNextCall",
    ]);
    const entry = { text, source: { evidence: [{ kind: "plan_item", itemId: open }] } };
    expect(agentMemoryGroundWork(entry as unknown as AgentMemoryEntry)).toEqual([
      open,
      "pli_12345678",
      done,
    ]);
  });

  it("says what showed a resting entry out of date", () => {
    const at = "2026-12-02T00:00:00.000Z";
    const shown = { in: "src/cache.ts", quote: "drop the newest entry first" };
    expect(agentMemoryDormancyText({ reason: "outdated", verdict: "changed", shown, at })).toBe(
      "something it states is no longer so, as src/cache.ts shows",
    );
    expect(
      agentMemoryDormancyText({
        reason: "outdated",
        verdict: "over",
        shown: { in: done, quote: "" },
        at,
      }),
    ).toBe(`it only reports work that ended, as ${done} shows`);
  });
});

import { describe, expect, it } from "vitest";

import {
  agentMemoryDormancyText,
  agentMemoryGroundLinesSince,
  agentMemoryGroundNames,
  agentMemoryGroundOutcome,
  agentMemoryGroundWork,
  parseAgentMemoryGroundResponse,
  type AgentMemoryEntry,
  type AgentMemoryGroundMaterial,
} from "../src/index.js";

const done = `pli_${"d".repeat(24)}`;
const open = `pli_${"0".repeat(24)}`;

const TEXT = "The oldest entry\ngoes first. Copy the entries before a loop drops them.";

const material: AgentMemoryGroundMaterial = {
  lesson: { kind: "result", subject: "cache/order", writtenAt: "2026-12-01T00:00:00Z", text: TEXT },
  work: [
    { id: done, state: "done", title: "Order the cache", finishedWhen: "It is ordered" },
    { id: open, state: "open", title: "Measure the cache", finishedWhen: "It is measured" },
  ],
  files: [
    {
      path: "src/cache.ts",
      exists: true,
      changesSince: ["2026-12-02 fix(cache): drop the newest entry first"],
      linesSince: [
        "  export function dropNewest(entries) {",
        "+   return entries.pop();",
        "  }",
        "…",
        "-   return entries.shift();",
      ],
    },
  ],
};

const answer = (verdict: string, shownIn = "", quote = "") => ({
  schemaVersion: 1,
  usefulPart: "",
  outdatedPart: "",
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
    // Over two shown lines, with other white space than the file's, and with the mark or without.
    const both = { in: "src/cache.ts", quote: "dropNewest(entries) { return entries.pop();" };
    for (const quote of [
      "dropNewest(entries) {\n return entries.pop();",
      "dropNewest(entries) {\n+   return entries.pop();",
    ])
      expect(read(answer("changed", "src/cache.ts", quote))).toEqual({
        verdict: "changed",
        shown: both,
      });
    expect(read(answer("changed", "src/cache.ts", "- return entries.shift();"))).toEqual({
      verdict: "changed",
      shown: { in: "src/cache.ts", quote: "return entries.shift();" },
    });
    expect(read(answer("over", done))).toEqual({ verdict: "over", shown: { in: done, quote: "" } });
    for (const [shownIn, quote] of [
      ["src/cache.ts", "drop the oldest entry first"],
      ["src/cache.ts", ""],
      ["src/cache.ts", "return"],
      // It stood there when the entry was written, so it is no evidence against it.
      ["src/cache.ts", "export function dropNewest(entries) {"],
      ["src/other.ts", words],
      ["", words],
      [open, ""],
      [`pli_${"9".repeat(24)}`, ""],
    ] as const)
      expect(read(answer("over", shownIn, quote))).toEqual({ verdict: "unproven" });
  });

  it("marks what came and went since the entry was written, and shows nothing when nothing did", () => {
    const written = "// a\n// b\n// c\nkeepNewest() {\n  one;\n}\n// d\n// e";
    const since = (now: string) => agentMemoryGroundLinesSince(written, now, ["keepNewest"]);
    expect(since(written)).toEqual([]);
    // Moved down, indented, and changed far from the name: the lines themselves are the same.
    expect(since(`// new\n${written.replace("  one;", "    one;")}\n// more`)).toEqual([]);
    expect(since(written.replace("  one;", "  two;"))).toEqual([
      "  // b",
      "  // c",
      "  keepNewest() {",
      "+   two;",
      "  }",
      "…",
      "-   one;",
    ]);
    expect(since("")).toEqual(["- // b", "- // c", "- keepNewest() {", "-   one;", "- }"]);
    expect(agentMemoryGroundLinesSince("", "keepNewest() {}", ["keepNewest"])).toEqual([
      "+ keepNewest() {}",
    ]);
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
      { ...answer("over", done), usefulPart: undefined },
    ])
      expect(() => read(value)).toThrow(TypeError);
  });

  it("keeps an entry whose work ended while a part of it is still of use", () => {
    for (const given of [answer("over", done), answer("over", open)]) {
      expect(read({ ...given, usefulPart: "Copy the entries." })).toEqual({ verdict: "keep" });
      expect(read({ ...given, usefulPart: " \n" }).verdict).not.toBe("keep");
    }
  });

  it("names the outdated words only when the entry holds them and the material shows it", () => {
    const quote = "return entries.pop();";
    const part = (outdatedPart: string, change: object = {}) =>
      read({
        ...answer("partly", "src/cache.ts", quote),
        usefulPart: "Copy the entries.",
        outdatedPart,
        ...change,
      });
    const shown = { in: "src/cache.ts", quote };
    const words = "The oldest entry goes first.";
    expect(part(words)).toEqual({ verdict: "partly", words, shown });
    // A part still of use makes another verdict on the words the same one.
    expect(part(words, { verdict: "changed" })).toEqual({ verdict: "partly", words, shown });
    expect(part(words, { usefulPart: "" })).toEqual({ verdict: "partly", words, shown });
    for (const [given, change] of [
      ["The newest entry goes first.", {}],
      [" ", {}],
      [words, { quote: "words of no line at all" }],
      [words, { shownIn: "src/other.ts" }],
    ] as const)
      expect(part(given, change)).toEqual({ verdict: "unproven" });
    expect(() => part(words, { outdatedPart: undefined })).toThrow(TypeError);
  });

  it("does only what both judgments found", () => {
    const shown = { in: "src/cache.ts", quote: "return entries.pop();" };
    const partly = (words: string) => ({ verdict: "partly" as const, words, shown });
    const whole = (verdict: "changed" | "over") => ({ verdict, shown });
    const [long, short, other] = [
      partly("The oldest entry goes first."),
      partly("oldest entry goes"),
      partly("Copy the entries"),
    ];
    const outcome = (first: Parameters<typeof agentMemoryGroundOutcome>[1], second: typeof first) =>
      agentMemoryGroundOutcome(TEXT, first, second!);
    const marks = { act: "mark", words: short.words, shown };
    expect(outcome(null, long)).toEqual({ act: "ask_again", doubted: long });
    expect(outcome(long, short)).toEqual(marks);
    expect(outcome(short, long)).toEqual(marks);
    expect(outcome(long, other)).toEqual({ act: "keep" });
    expect(outcome(whole("changed"), short)).toEqual(marks);
    expect(outcome(short, whole("changed"))).toEqual(marks);
    expect(outcome(whole("over"), short)).toEqual({ act: "keep" });
    expect(outcome(short, whole("over"))).toEqual({ act: "keep" });
    expect(outcome(whole("changed"), whole("over"))).toEqual({ act: "rest", found: whole("over") });
    for (const verdict of ["keep", "unsure", "unproven"] as const)
      expect(agentMemoryGroundOutcome(TEXT, whole("changed"), { verdict })).toEqual({
        act: "keep",
      });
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

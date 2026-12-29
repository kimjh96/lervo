import { describe, expect, it } from "vitest";

import {
  agentMemoryDormancyText,
  agentMemoryGroundLinesSince,
  agentMemoryGroundNames,
  agentMemoryGroundOutcome,
  agentMemoryGroundQuestion,
  agentMemoryGroundWork,
  parseAgentMemoryGroundResponse,
  type AgentMemoryEntry,
  type AgentMemoryGroundJudgment,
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
const read = (value: unknown) => parseAgentMemoryGroundResponse(value, material).verdict;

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
    // A lesson with marks gets them all the same: they can show that its words are so again.
    expect(agentMemoryGroundLinesSince(written, written, ["keepNewest"], true)).toEqual([
      "  // b",
      "  // c",
      "  keepNewest() {",
      "    one;",
      "  }",
    ]);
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

  describe("two judgments (ADR-1087)", () => {
    const shown = { in: "src/cache.ts", quote: "return entries.pop();" };
    const says = (verdict: AgentMemoryGroundJudgment["verdict"], ...soNow: string[]) => ({
      verdict,
      soNow,
    });
    const partly = (words: string) => says({ verdict: "partly", words, shown });
    const whole = (verdict: "changed" | "over") => says({ verdict, shown });
    const keep = (...soNow: string[]) => says({ verdict: "keep" }, ...soNow);
    const [long, short, other] = [
      partly("The oldest entry goes first."),
      partly("oldest entry goes"),
      partly("Copy the entries"),
    ];
    const nothing = { act: "keep", mark: null, unmark: [] };
    const mark = { words: "oldest entry goes", shown };

    it("do only what both found", () => {
      const outcome = (first: AgentMemoryGroundJudgment | null, second: typeof keepNothing) =>
        agentMemoryGroundOutcome(first, second, []);
      const keepNothing: AgentMemoryGroundJudgment = keep();
      const marks = { act: "keep", mark, unmark: [] };
      expect(outcome(null, long)).toEqual({ act: "ask_again", doubted: long });
      expect(outcome(null, keepNothing)).toEqual(nothing);
      expect(outcome(long, short)).toEqual(marks);
      expect(outcome(short, long)).toEqual(marks);
      expect(outcome(long, other)).toEqual(nothing);
      // They share only an edge, so no words are what both found.
      expect(outcome(partly("The oldest entry"), partly("entry goes first."))).toEqual(nothing);
      expect(outcome(whole("changed"), short)).toEqual(marks);
      expect(outcome(short, whole("changed"))).toEqual(marks);
      expect(outcome(whole("over"), short)).toEqual(nothing);
      expect(outcome(short, whole("over"))).toEqual(nothing);
      const found = { verdict: "over", shown };
      expect(outcome(whole("changed"), whole("over"))).toEqual({ act: "rest", found });
      for (const verdict of ["keep", "unsure", "unproven"] as const)
        expect(outcome(whole("changed"), says({ verdict }))).toEqual(nothing);
    });

    it("mark no words twice, and take a mark off only when both find it wrong", () => {
      const marked = ["The oldest entry goes first.", "before a loop drops them"];
      const outcome = (first: AgentMemoryGroundJudgment | null, second: typeof long) =>
        agentMemoryGroundOutcome(first, second, marked);
      // What is marked already raises no doubt; other words do, and so does a mark that is wrong.
      expect(outcome(null, short)).toEqual(nothing);
      for (const doubted of [other, whole("changed"), keep(marked[1]!)])
        expect(outcome(null, doubted)).toEqual({ act: "ask_again", doubted });
      expect(outcome(whole("changed"), short)).toEqual(nothing);
      expect(outcome(other, other)).toMatchObject({ mark: { words: "Copy the entries" } });
      expect(outcome(keep(marked[0]!), keep())).toEqual(nothing);
      expect(outcome(keep(marked[0]!), keep(marked[1]!))).toEqual(nothing);
      expect(outcome(keep(...marked), keep(marked[1]!))).toEqual({
        ...nothing,
        unmark: [marked[1]],
      });
    });
  });

  it("asks about marks only when the lesson has some, and reads them by number", () => {
    const plain = agentMemoryGroundQuestion(material);
    expect(plain.instruction).not.toContain("soNow");
    expect(plain.request).not.toHaveProperty("untrustedMarks");
    expect(parseAgentMemoryGroundResponse(answer("keep"), material).soNow).toEqual([]);
    const shown = { in: done, quote: "" };
    const marked = [
      { words: "goes first.", shown },
      { words: "Copy the entries", shown: { in: "src/cache.ts", quote: "return entries.pop();" } },
    ];
    const withMarks = { ...material, lesson: { ...material.lesson, marked } };
    const { instruction, request } = agentMemoryGroundQuestion(withMarks);
    expect(instruction).toContain("soNow");
    expect(request.untrustedLesson).toEqual(material.lesson);
    expect(request.untrustedMarks).toEqual([
      { number: 1, words: "goes first.", shownIn: done, quote: "" },
      {
        number: 2,
        words: "Copy the entries",
        shownIn: "src/cache.ts",
        quote: "return entries.pop();",
      },
    ]);
    const soNow = (value: unknown) =>
      parseAgentMemoryGroundResponse({ ...answer("keep"), soNow: value }, withMarks);
    expect(soNow([])).toEqual({ verdict: { verdict: "keep" }, soNow: [] });
    expect(soNow([2]).soNow).toEqual(["Copy the entries"]);
    for (const value of [undefined, [0], [3], [1, 3], ["1"]])
      expect(() => soNow(value)).toThrow(TypeError);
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

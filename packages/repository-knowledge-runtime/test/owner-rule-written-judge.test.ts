import { describe, expect, it } from "vitest";

import { judgeWrittenFiles, type WrittenRule } from "../src/owner-rule-written-judge.js";
import type { OwnerRuleTurnAsk } from "../src/owner-rule-turn-judge.js";

const RULE_TEXT = "# Name values\n\nDo not embed literals in logic.";
const rule = (paths: string[], ruleId = "rule_values"): WrittenRule => ({
  ruleId,
  text: RULE_TEXT,
  paths: new Set(paths),
});
const file = (path: string, line: string) => ({
  path,
  diff: `diff --git a/${path} b/${path}\n@@ -0,0 +1 @@\n+${line}\n`,
});
const place = {
  rule: 0,
  file: 0,
  quote: "wait(500)",
  ruleWords: "Do not embed literals",
  reason: "500 is a literal.",
};
type Request = Parameters<OwnerRuleTurnAsk>[0];

/** Names `places` in each part, and answers each check with `verdict`. */
function fakeAsk(places: object[], verdict: string | null = "break") {
  const calls: Request[] = [];
  const ask: OwnerRuleTurnAsk = async (call) => {
    calls.push(call);
    if (call.stage === "judge")
      return { status: "answered", value: { schemaVersion: 1, breaks: places } };
    return verdict === null
      ? { status: "failed", reason: "timeout" }
      : { status: "answered", value: { schemaVersion: 1, reason: "r", verdict } };
  };
  return { ask, calls };
}

describe("the judgment of what a commit wrote (ADR-0968)", () => {
  const files = [file("a.ts", "wait(500);")];

  it("confirms a named place that stands in the diff and the rule, by an independent check", async () => {
    const { ask, calls } = fakeAsk([place]);
    expect(await judgeWrittenFiles({ files, rules: [rule(["a.ts"])], ask })).toEqual({
      breaks: [
        {
          rule: { ruleId: "rule_values", text: RULE_TEXT },
          path: "a.ts",
          quote: "wait(500)",
          ruleWords: place.ruleWords,
          reason: place.reason,
        },
      ],
      failed: [],
      tooLong: [],
      cleared: 0,
      undecided: 0,
    });
    expect(calls.map(({ stage }) => stage)).toEqual(["judge", "check"]);
  });

  it("makes no call for files no rule covers, and shows each rule only its own files", async () => {
    const none = fakeAsk([place]);
    await judgeWrittenFiles({ files, rules: [rule(["b.ts"])], ask: none.ask });
    expect(none.calls).toEqual([]);
    const two = fakeAsk([{ ...place, file: 1, quote: "other" }]);
    const judged = await judgeWrittenFiles({
      files: [files[0]!, file("b.ts", "other"), file("c.ts", "uncovered")],
      rules: [rule(["a.ts"]), rule(["b.ts"], "rule_b")],
      ask: two.ask,
    });
    expect(two.calls[0]!.request).toMatchObject({
      untrustedRules: [{ coveredFiles: [0] }, { coveredFiles: [1] }],
      untrustedFiles: [{ path: "a.ts" }, { path: "b.ts" }],
    });
    // The first rule does not cover the second file, so the place names nothing.
    expect(judged).toMatchObject({ breaks: [], undecided: 1 });
  });

  it("counts a place neither line nor rule holds, a check that failed, and one that cannot tell, as undecided", async () => {
    const rules = [rule(["a.ts"])];
    for (const [places, verdict] of [
      [[{ ...place, quote: "not written" }], "break"],
      [[{ ...place, ruleWords: "words the rule lacks" }], "break"],
      [[place], null],
      [[place], "cannot_tell"],
      [[place], "kept"],
    ] as const)
      expect(
        await judgeWrittenFiles({ files, rules, ask: fakeAsk([...places], verdict).ask }),
      ).toMatchObject({ breaks: [], cleared: 0, undecided: 1 });
    expect(
      await judgeWrittenFiles({ files, rules, ask: fakeAsk([place], "no_break").ask }),
    ).toMatchObject({ breaks: [], cleared: 1, undecided: 0 });
  });

  it("checks the first 64 places a call names, and counts the rest as undecided", async () => {
    const lines = Array.from({ length: 70 }, (_, at) => `wait(${at});`);
    const many = {
      path: "a.ts",
      diff: `@@ -0,0 +1,70 @@\n${lines.map((line) => `+${line}\n`).join("")}`,
    };
    const { ask, calls } = fakeAsk(lines.map((quote) => ({ ...place, quote })));
    const judged = await judgeWrittenFiles({ files: [many], rules: [rule(["a.ts"])], ask });
    expect(judged.breaks.map(({ quote }) => quote)).toEqual(lines.slice(0, 64));
    expect(judged).toMatchObject({ failed: [], undecided: 6 });
    expect(calls).toHaveLength(65);
  });

  it("names the files of a call that failed or answered outside the contract", async () => {
    for (const answer of [
      { status: "failed", reason: "timeout" },
      { status: "answered", value: { breaks: "none" } },
    ] as const)
      expect(
        await judgeWrittenFiles({ files, rules: [rule(["a.ts"])], ask: async () => answer }),
      ).toMatchObject({ breaks: [], failed: ["a.ts"], undecided: 0 });
  });

  it("reads at most eight parts of a commit, and names the files past them", async () => {
    const big = Array.from({ length: 10 }, (_, at) => file(`f${at}.ts`, "x".repeat(20_000)));
    const { ask, calls } = fakeAsk([]);
    const judged = await judgeWrittenFiles({
      files: big,
      rules: [rule(big.map(({ path }) => path))],
      ask,
    });
    expect(calls).toHaveLength(8);
    expect(judged.tooLong).toEqual(["f8.ts", "f9.ts"]);
  });
});

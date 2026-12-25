import { describe, expect, it } from "vitest";

import { heldUntil, writesByHeldRules } from "../src/terminal-held-rules.js";

const rule = (letter: string) => `rule_${letter.repeat(24)}`;
const at = (ms: number) => new Date(Date.parse("2026-12-23T06:00:00.000Z") + ms);
const file = (path: string, ms: number) => ({ path, at: at(ms).getTime() });

describe("the rules a session held at an earlier time (ADR-0908)", () => {
  it("keeps the rules of an emptied context, and no other delivered item", () => {
    const held = heldUntil(undefined, { [rule("a")]: "sha256:a", memory_1: "sha256:m" }, at(0));
    expect(held).toEqual([{ until: at(0).toISOString(), rules: { [rule("a")]: "sha256:a" } }]);
  });

  it("keeps the last two contexts", () => {
    const held = [1, 2, 3].reduce<ReturnType<typeof heldUntil>>(
      (earlier, ms) => heldUntil(earlier, {}, at(ms)),
      [],
    );
    expect(held.map(({ until }) => until)).toEqual([at(2).toISOString(), at(3).toISOString()]);
  });

  it("checks each file against the first context that ended at or after its write", () => {
    const first = { [rule("a")]: "a" };
    const second = { [rule("b")]: "b" };
    const delivered = { [rule("c")]: "c" };
    const session = {
      delivered,
      heldBefore: [
        { until: at(10).toISOString(), rules: first },
        { until: at(20).toISOString(), rules: second },
      ],
    };
    const files = [file("one", 10), file("two", 11), file("three", 21), file("one", 21)];
    expect(writesByHeldRules(files, session)).toEqual([
      { paths: ["one"], delivered: first },
      { paths: ["two"], delivered: second },
      { paths: ["three", "one"], delivered },
    ]);
    expect(writesByHeldRules([], session)).toEqual([]);
  });
});

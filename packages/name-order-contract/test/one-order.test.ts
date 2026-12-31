import { describe, expect, it } from "vitest";

import { inOneOrder, isSameName } from "../src/index.mjs";

const NAMES = ["b", "a", "B", "가", "ch", "ci", "h", "a-2", "a-10", "é", "e\u0301", "é", ""];

describe("one order", () => {
  it("orders as a process that names no locale does", () => {
    expect(["가", "h", "ci", "ch", "B", "b", "a"].sort(inOneOrder)).toEqual([
      "a",
      "b",
      "B",
      "ch",
      "ci",
      "h",
      "가",
    ]);
  });

  it("ties only equal strings, also where a collation sees none apart", () => {
    const composed = "caf\u00e9";
    const decomposed = "cafe\u0301";
    expect(composed.localeCompare(decomposed, "en")).toBe(0);
    expect(inOneOrder(composed, decomposed)).toBe(1);
    expect(inOneOrder(decomposed, composed)).toBe(-1);
    expect(inOneOrder(composed, composed)).toBe(0);
  });

  it("gives one answer whatever order the names came in", () => {
    const sorted = [...NAMES].sort(inOneOrder);
    for (let shift = 0; shift < NAMES.length; shift += 1)
      expect([...NAMES.slice(shift), ...NAMES.slice(0, shift)].reverse().sort(inOneOrder)).toEqual(
        sorted,
      );
  });

  it("reads names that differ in letter case as one, and in an accent as two", () => {
    expect(isSameName("Bora", "bora")).toBe(true);
    expect(isSameName("Bora", "Böra")).toBe(false);
    expect(isSameName("Bora", "Bora ")).toBe(false);
  });
});

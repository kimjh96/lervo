import { describe, expect, it } from "vitest";

import { WaitingLines } from "../src/features/conversation/model/waiting-lines";

/** A list that holds the rows a, b, c, and d, whose reader has the upper edges of b and c in view. */
function reading() {
  const lines = new WaitingLines();
  lines.admit(["a", "b", "c", "d"]);
  lines.stands(new Set(["b", "c"]));
  const waits = (...rows: string[]) => [...lines.admit(rows).waits];
  return { lines, waits };
}

describe("a line that comes late", () => {
  it("waits while its place is in view, with every other line of that place", () => {
    const { waits } = reading();
    expect(waits("a", "b", "x", "y", "c", "d")).toEqual(["x", "y"]);
    // A view may be worked out twice for the same rows.
    expect(waits("a", "b", "x", "y", "c", "d")).toEqual(["x", "y"]);
  });

  it("waits while the row it would name is in view, though its own place is not", () => {
    const { lines } = reading();
    const admit = () => [...lines.admit(["a", "b", "c", "x", "d"], () => "e").waits];
    lines.stands(new Set(["e"]));
    expect(admit()).toEqual(["x"]);
    expect(lines.stands(new Set(["b"]))).toBe(true);
    expect(admit()).toEqual([]);
  });

  it("goes in above the view, below it, and after the last row", () => {
    const { waits } = reading();
    expect(waits("0", "a", "b", "c", "x", "d", "e")).toEqual([]);
  });

  it("goes in once its place has left the view, and not before the scroll rests", () => {
    const { lines, waits } = reading();
    waits("a", "b", "x", "c", "d");
    expect(lines.stands("moving")).toBe(false);
    expect(waits("a", "b", "x", "c", "d")).toEqual(["x"]);
    expect(lines.stands(new Set(["d"]))).toBe(true);
    const { waits: left, entered } = lines.admit(["a", "b", "x", "c", "d"]);
    expect([left.size, entered.size]).toEqual([0, 0]);
  });

  it("waits wherever it lands while a scroll moves", () => {
    const { lines, waits } = reading();
    lines.stands("moving");
    expect(waits("a", "x", "b", "c", "d", "e")).toEqual(["x"]);
  });

  it("arrives as the reader comes to the live end, until they leave it", () => {
    const { lines, waits } = reading();
    waits("a", "b", "x", "c", "d");
    expect(lines.stands("end")).toBe(true);
    const rows = ["a", "b", "x", "c", "d"];
    expect([...lines.admit(rows).entered]).toEqual(["x"]);
    expect([...lines.admit(rows).entered]).toEqual(["x"]);
    expect(lines.stands("end")).toBe(false);
    expect(lines.stands("moving")).toBe(true);
    expect(lines.admit(rows).entered.size).toBe(0);
  });

  it("goes in without an arrival with a jump to the end", () => {
    const { lines, waits } = reading();
    waits("a", "b", "x", "c", "d");
    expect(lines.letIn(true)).toBe(true);
    const { waits: left, entered } = lines.admit(["a", "b", "x", "c", "d"]);
    expect([left.size, entered.size]).toEqual([0, 0]);
  });

  it("goes in without an arrival once a jump has read the end", () => {
    const { lines, waits } = reading();
    const rows = ["a", "b", "x", "c", "d"];
    waits(...rows);
    expect(lines.letIn(false)).toBe(false);
    lines.stands("moving");
    expect(waits(...rows)).toEqual(["x"]);
    expect(lines.stands("end")).toBe(true);
    const { waits: left, entered } = lines.admit(rows);
    expect([left.size, entered.size]).toEqual([0, 0]);
  });

  it("still waits after a jump that let nothing in", () => {
    const { lines, waits } = reading();
    expect(lines.letIn(true)).toBe(false);
    expect(waits("a", "b", "x", "c", "d")).toEqual(["x"]);
  });

  it("never waits at the live end, nor in the place of a row that left", () => {
    const { lines, waits } = reading();
    expect(waits("a", "x", "c", "d")).toEqual([]);
    lines.stands("end");
    expect(waits("a", "x", "y", "c", "d")).toEqual([]);
  });
});

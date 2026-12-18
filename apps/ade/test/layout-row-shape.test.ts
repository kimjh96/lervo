// A scroll step whose held row strayed names the part under it whose height changed.
import { describe, expect, it } from "vitest";

// @ts-expect-error The layout check helpers are a plain script without type declarations.
import { changedParts } from "../scripts/layout-row-shape.mjs";

type Part = [string, { kind: string | null; height: number }];

const row = (name: string, height: number, kind: string | null = "agent_message"): Part => [
  name,
  { kind, height },
];

describe("changedParts", () => {
  it("names only the parts whose height changed, to a tenth of a pixel", () => {
    const from = [row("row 3", 120), row("row 2", 40.04), row("padding", 0, null)];
    const to = [row("row 3", 120), row("row 2", 44.04), row("padding", 0, null)];
    expect(changedParts(from, to)).toEqual([
      { part: "row 2", kind: "agent_message", from: 40, to: 44 },
    ]);
  });

  it("names a part that came or left with null on the side it was missing from", () => {
    const from = [row("row 1", 30), row("row 0", 20)];
    const to = [row("row 1", 30), row("row 1 gap", 4, null)];
    expect(changedParts(from, to)).toEqual([
      { part: "row 0", kind: "agent_message", from: 20, to: null },
      { part: "row 1 gap", kind: null, from: null, to: 4 },
    ]);
  });

  it("names nothing for a step whose shapes match", () => {
    const shape = [row("row 0", 20), row("end room", 20, null)];
    expect(changedParts(shape, [...shape])).toEqual([]);
  });

  it("is null when the held row left the page on either side", () => {
    expect(changedParts(null, [row("row 0", 20)])).toBeNull();
    expect(changedParts([row("row 0", 20)], null)).toBeNull();
  });
});

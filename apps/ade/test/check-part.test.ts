// A browser check that runs in parts on several runners must play every scene once over its parts
// (ADR-1183): a scene in no part would leave CI without a word.
import { afterEach, describe, expect, it, vi } from "vitest";

import { entriesOfPart, partAsked, scenesToRun } from "../scripts/check-part.mjs";

const scenes = (count: number) => Array.from({ length: count }, (_, index) => `scene ${index}`);
const checksOf = (count: number) => Object.fromEntries(scenes(count).map((name) => [name, name]));

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the parts of a browser check", () => {
  it("hold every scene once, and differ by one scene at most", () => {
    for (const of of [1, 2, 3, 5])
      for (const count of [5, 6, 69, 104]) {
        const parts = Array.from({ length: of }, (_, index) =>
          entriesOfPart(scenes(count), { part: index + 1, of }),
        );
        expect(parts.flat().sort()).toEqual(scenes(count).sort());
        const sizes = parts.map((part) => part.length);
        expect(Math.max(...sizes) - Math.min(...sizes)).toBeLessThanOrEqual(1);
      }
  });

  it("refuse a part that holds no scene, which would pass having shown nothing", () => {
    expect(() => entriesOfPart(scenes(1), { part: 2, of: 2 })).toThrow("holds none");
  });

  it("are read from one whole argument, and anything else is refused", () => {
    expect(partAsked(["--shots", "out"])).toBeNull();
    expect(partAsked(["--shots", "out", "--part=2/3"])).toEqual({ part: 2, of: 3 });
    for (const args of [
      ["--part"],
      ["--part", "1/2"],
      ["--part=0/2"],
      ["--part=3/2"],
      ["--part=1"],
      ["--parts=1/2"],
      ["--part=1/2", "--part=2/2"],
    ])
      expect(() => partAsked(args), args.join(" ")).toThrow("a part reads --part=1/2");
  });

  it("say how many scenes a part plays of how many", () => {
    const written: unknown[] = [];
    vi.spyOn(process.stdout, "write").mockImplementation((text) => written.push(text) > 0);
    expect(scenesToRun(checksOf(3), []).map(([name]) => name)).toEqual(scenes(3));
    expect(written).toEqual([]);
    expect(scenesToRun(checksOf(3), ["--part=1/2"]).map(([name]) => name)).toEqual([
      "scene 0",
      "scene 2",
    ]);
    expect(written).toEqual(["part 1/2: 2 of 3 scenes\n"]);
  });
});

import { describe, expect, it } from "vitest";
import { footprintBytes, memoryGrowth } from "../scripts/webview-memory.mjs";

const MIB = 1024 * 1024;
const samples = (levels: readonly number[]) =>
  levels.map((level, index) => ({ atMs: index * 3_000, bytes: level * MIB }));

describe("the web process's memory while a scenario runs", () => {
  it("reads the bytes footprint names, and nothing when it names none", () => {
    expect(footprintBytes("Lervo [836]: 64-bit    Footprint: 7476348928 B\n")).toBe(7_476_348_928);
    expect(footprintBytes("footprint: no such process")).toBeNull();
  });

  it("counts growth from the level after opening, and one high sample changes no level", () => {
    // The first four samples fall in the opening, whose own highest does not count.
    expect(memoryGrowth(samples([10, 90, 1_200, 280, 300, 900, 310, 320, 330, 340]))).toEqual({
      memoryStartMb: 310,
      memoryEndMb: 330,
      memoryGrowthMb: 20,
      memoryHighestMb: 900,
    });
  });

  it("says the growth is unknown when there are too few samples for two levels", () => {
    expect(memoryGrowth(samples([10, 90, 200, 280, 300, 310, 320, 330, 340]))).toEqual({
      memoryGrowthMb: null,
      memoryHighestMb: null,
    });
    expect(memoryGrowth([])).toEqual({ memoryGrowthMb: null, memoryHighestMb: null });
  });
});

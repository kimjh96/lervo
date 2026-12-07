// ADR-0726 "Agent memory performance": the meter a hook times its memory selection with.
import { describe, expect, it } from "vitest";

import { measured, memorySelectionMeter } from "../src/terminal-memory-meter.js";

/** Spins for at least `ms` milliseconds of wall and CPU time. */
function spin(ms: number): void {
  const until = performance.now() + ms;
  while (performance.now() < until);
}

describe("the memory selection meter", () => {
  it("claims no time before a step ran, then the time of every step since the last take", async () => {
    const meter = memorySelectionMeter();
    expect(meter.take()).toBeUndefined();
    expect(meter.measure(() => (spin(5), "read"))).toBe("read");
    await expect(
      meter.measure(async () => {
        spin(5);
        await new Promise((settle) => setTimeout(settle, 5));
        return "selected";
      }),
    ).resolves.toBe("selected");
    const time = meter.take()!;
    // Both steps' wall time: 5 ms spun, 5 ms spun, and 5 ms waited.
    expect(time.wallMicroseconds).toBeGreaterThanOrEqual(14_000);
    // CPU counts the spins and not the wait, give or take the clock's grain.
    expect(time.cpuMicroseconds).toBeGreaterThanOrEqual(8_000);
    expect(time.cpuMicroseconds).toBeLessThanOrEqual(time.wallMicroseconds + 2_000);
    // A take resets the meter, so the next delivery claims only what ran after it.
    expect(meter.take()).toBeUndefined();
    meter.measure(() => spin(1));
    expect(meter.take()!.wallMicroseconds).toBeLessThan(time.wallMicroseconds);
  });

  it("counts a step that throws or rejects, and passes the failure on", async () => {
    const meter = memorySelectionMeter();
    expect(() =>
      meter.measure(() => {
        spin(2);
        throw new Error("unreadable");
      }),
    ).toThrow("unreadable");
    expect(meter.take()!.wallMicroseconds).toBeGreaterThanOrEqual(1_900);
    await expect(
      meter.measure(async () => {
        spin(2);
        throw new Error("rejected");
      }),
    ).rejects.toThrow("rejected");
    expect(meter.take()!.wallMicroseconds).toBeGreaterThanOrEqual(1_900);
  });

  it("runs the work plainly for a hook without a meter", () => {
    expect(measured(undefined, () => 7)).toBe(7);
    const meter = memorySelectionMeter();
    expect(measured(meter, () => 8)).toBe(8);
    expect(meter.take()).toBeDefined();
  });
});

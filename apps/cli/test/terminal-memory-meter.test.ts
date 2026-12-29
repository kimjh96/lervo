// ADR-0726 "Agent memory performance": the meter a hook times its memory selection with.
import { Worker } from "node:worker_threads";

import { describe, expect, it, onTestFinished } from "vitest";

import { measured, memorySelectionMeter } from "../src/terminal-memory-meter.js";

/** Spins for at least `ms` milliseconds of wall and CPU time: a busy host may give no CPU meanwhile. */
function spin(ms: number): void {
  const until = performance.now() + ms;
  const before = process.cpuUsage();
  const spun = () => {
    const { user, system } = process.cpuUsage(before);
    return user + system;
  };
  while (performance.now() < until || spun() < ms * 1_000);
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
    // CPU counts at least the spins. It has no upper bound in wall time: the process's other threads
    // count too (see the next test).
    expect(time.cpuMicroseconds).toBeGreaterThanOrEqual(8_000);
    // A take resets the meter, so the next delivery claims only what ran after it.
    expect(meter.take()).toBeUndefined();
    meter.measure(() => spin(1));
    expect(meter.take()!.wallMicroseconds).toBeLessThan(time.wallMicroseconds);
  });

  it("counts the CPU of the process's other threads, so CPU can exceed wall time", async () => {
    // A worker spins until the test ends while the measured step only waits: the step's own thread uses next to no CPU,
    // yet the meter counts the worker's, because the clock is the whole process's.
    const worker = new Worker(
      "const { parentPort } = require('node:worker_threads'); parentPort.postMessage('spinning'); for (;;);",
      { eval: true },
    );
    onTestFinished(async () => {
      await worker.terminate();
    });
    await new Promise((started) => worker.once("message", started));
    const meter = memorySelectionMeter();
    await meter.measure(() => new Promise((settle) => setTimeout(settle, 40)));
    const time = meter.take()!;
    expect(time.wallMicroseconds).toBeGreaterThanOrEqual(39_000);
    expect(time.cpuMicroseconds).toBeGreaterThanOrEqual(10_000);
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

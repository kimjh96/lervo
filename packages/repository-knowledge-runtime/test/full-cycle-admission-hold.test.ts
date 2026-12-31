import { expect, it } from "vitest";

import { freeSlotWithWaiterAhead, waitInChild } from "./full-cycle-admission-fixture.js";

it(
  "keeps a waiter's process alive behind a live waiter on a free slot until it is admitted",
  { timeout: 60_000 },
  async () => {
    const { path, depart } = await freeSlotWithWaiterAhead();
    const waiter = waitInChild(path, 30_000);
    try {
      await waiter.saw("waiting");
      // Nothing else keeps the child's event loop busy: an unheld wait ends the process here.
      await new Promise((settle) => setTimeout(settle, 1_000));
      expect(waiter.child.exitCode).toBeNull();
      depart();
      await waiter.saw("admitted");
      expect(await waiter.exited).toBe(0);
    } finally {
      depart();
      waiter.child.kill("SIGKILL");
    }
  },
);

it(
  "ends a held wait behind a waiter that never leaves at its deadline, with its code",
  { timeout: 60_000 },
  async () => {
    const { path, depart } = await freeSlotWithWaiterAhead();
    const started = Date.now();
    const waiter = waitInChild(path, 2_000);
    try {
      await waiter.saw("knowledge_cancelled");
      expect(Date.now() - started).toBeGreaterThanOrEqual(2_000);
      expect(await waiter.exited).toBe(0);
    } finally {
      depart();
      waiter.child.kill("SIGKILL");
    }
  },
);

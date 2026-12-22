import { expect, it } from "vitest";

import { residentActivity } from "../src/resident-activity.js";

it("counts cycles that overlap and takes each back when it settles, also on a failure", async () => {
  const activity = residentActivity();
  let end!: () => void;
  const first = activity.cycle(() => new Promise<void>((resolve) => (end = resolve)));
  await expect(
    activity.cycle(async () => {
      expect(activity.read()).toEqual({ running: 2, waiting: 0 });
      throw new Error("Cycle failed");
    }),
  ).rejects.toThrow("Cycle failed");
  expect(activity.read()).toEqual({ running: 1, waiting: 0 });
  end();
  await first;
  expect(activity.read()).toEqual({ running: 0, waiting: 0 });
});

it("counts a cycle that asks for admission as waiting, not running, until the request settles", async () => {
  const activity = residentActivity();
  await activity.cycle(async () => {
    await activity.admission(async () =>
      expect(activity.read()).toEqual({ running: 0, waiting: 1 }),
    );
    expect(activity.read()).toEqual({ running: 1, waiting: 0 });
    await expect(
      activity.admission(async () => {
        throw new Error("knowledge_cancelled");
      }),
    ).rejects.toThrow("knowledge_cancelled");
    expect(activity.read()).toEqual({ running: 1, waiting: 0 });
  });
});

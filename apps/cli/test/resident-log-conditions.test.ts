import { expect, it } from "vitest";

import { residentLogConditions } from "../src/resident-log-conditions.js";

const readCycles = () => ({ running: 1, waiting: 3 });

it("reads the one-minute load average and the cycles", () => {
  expect(residentLogConditions({ readLoad: () => [24.3145, 9, 5], readCycles })).toEqual({
    loadAverage: 24.31,
    cycles: { running: 1, waiting: 3 },
  });
});

it("keeps a measured zero apart from an unread value", () => {
  expect(residentLogConditions({ readLoad: () => [0, 0, 0], readCycles }).loadAverage).toBe(0);
});

it.each([
  ["no value", () => []],
  ["a value that is not a number", () => [Number.NaN]],
  [
    "a failed read",
    () => {
      throw new Error("uv_uptime");
    },
  ],
])("leaves the load unknown on %s", (_case, readLoad: () => number[]) => {
  expect(residentLogConditions({ readLoad, readCycles })).toEqual({
    loadAverage: null,
    cycles: { running: 1, waiting: 3 },
  });
});

it("leaves the cycles unknown when they cannot be read, and keeps the load", () => {
  expect(
    residentLogConditions({
      readLoad: () => [2],
      readCycles: () => {
        throw new Error("unread");
      },
    }),
  ).toEqual({ loadAverage: 2, cycles: null });
});

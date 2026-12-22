import { expect, it } from "vitest";

import { residentProgress } from "../src/resident-progress.js";

function clocked() {
  let time = 1_000;
  const progress = residentProgress(() => time);
  return { progress, at: (value: number) => (time = value), moved: () => +progress.movedAt() };
}

it("moves now without a step, and stands still at a step's last boundary", () => {
  const { progress, at, moved } = clocked();
  at(2_000);
  expect(moved()).toBe(2_000);
  const step = progress.begin();
  at(3_000);
  expect(moved()).toBe(2_000);
  step.moved();
  at(9_000);
  expect(moved()).toBe(3_000);
  step.end();
  expect(moved()).toBe(9_000);
});

it("moves now while a step waits its turn, until the step works again", () => {
  const { progress, at, moved } = clocked();
  const step = progress.begin();
  step.waiting();
  at(5_000);
  expect(moved()).toBe(5_000);
  step.moved();
  at(8_000);
  expect(moved()).toBe(5_000);
});

it("answers for the step that has been still the longest, past one that waits or moves", () => {
  const { progress, at, moved } = clocked();
  progress.begin();
  at(2_000);
  const cycle = progress.begin();
  cycle.waiting();
  at(4_000);
  expect(moved()).toBe(1_000);
  cycle.moved();
  expect(moved()).toBe(1_000);
});

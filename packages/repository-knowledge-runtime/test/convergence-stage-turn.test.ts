import { expect, it } from "vitest";

import {
  CONVERGENCE_STAGE_WORK_MILLISECONDS,
  convergenceStageTurn,
} from "../src/convergence-stage-turn.js";

function turn(options: { admitted?: boolean; contended?: boolean } = {}) {
  let now = 0;
  const stages = convergenceStageTurn({
    now: () => now,
    admitted: async () => options.admitted ?? true,
    contended: async () => options.contended ?? false,
  });
  return { ...stages, pass: (milliseconds: number) => void (now += milliseconds) };
}

it("does not charge the work before the first stage to the stage budget (ADR-0893)", async () => {
  const f = turn();
  f.pass(CONVERGENCE_STAGE_WORK_MILLISECONDS * 10);
  expect(await f.stageAdmitted("assessment")).toBe(true);
  expect(await f.shouldYield()).toBe(false);
});

it("yields once the stages themselves used the budget, counted from the first", async () => {
  const f = turn();
  await f.stageAdmitted("assessment");
  f.pass(CONVERGENCE_STAGE_WORK_MILLISECONDS - 1);
  expect(await f.shouldYield()).toBe(false);
  await f.stageAdmitted("assessment");
  f.pass(1);
  expect(await f.shouldYield()).toBe(true);
});

it("yields to a waiting repository at once and passes a refused admission through", async () => {
  const f = turn({ admitted: false, contended: true });
  expect(await f.stageAdmitted("assessment")).toBe(false);
  expect(await f.shouldYield()).toBe(true);
});

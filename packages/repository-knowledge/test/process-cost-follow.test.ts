// ADR-0960: a run says which cost scope it is in while it runs, apart from any other run.
import { expect, it } from "vitest";

import {
  followProcessCostScopes,
  measureProcessCost,
  withProcessCostScope,
} from "../src/process-cost-observation.js";

it("hears each scope that starts, the one it returns to when a nested one ends, and null when none is open", async () => {
  const heard: (string | null)[] = [];
  const value = await followProcessCostScopes(
    (scope) => heard.push(scope),
    async () => {
      await withProcessCostScope("owner_turns", async () => {
        await withProcessCostScope("rule_report", async () => undefined);
        withProcessCostScope("scan", () => undefined);
      });
      await withProcessCostScope("convergence", async () => undefined);
      return 7;
    },
  );
  expect(value).toBe(7);
  expect(heard).toEqual([
    "owner_turns",
    "owner_turns/rule_report",
    "owner_turns",
    "owner_turns/scan",
    "owner_turns",
    null,
    "convergence",
    null,
  ]);
});

it("names the scope still open when a sibling that started earlier ends first", async () => {
  const heard: (string | null)[] = [];
  let endFirst = () => undefined as void;
  let endSecond = () => undefined as void;
  await followProcessCostScopes(
    (scope) => heard.push(scope),
    async () => {
      const first = withProcessCostScope("first", () => new Promise<void>((r) => (endFirst = r)));
      const second = withProcessCostScope(
        "second",
        () => new Promise<void>((r) => (endSecond = r)),
      );
      endFirst();
      await first;
      endSecond();
      await second;
    },
  );
  expect(heard).toEqual(["first", "second", "second", null]);
});

it("hears its own run only, also through a measurement, and leaves the measured cost as it was", async () => {
  const heard = { one: [] as (string | null)[], two: [] as (string | null)[] };
  const run = (key: "one" | "two") =>
    followProcessCostScopes(
      (scope) => heard[key].push(scope),
      () =>
        measureProcessCost(() =>
          withProcessCostScope(`${key}_step`, () => new Promise((r) => setTimeout(r, 5))),
        ),
    );
  const [one] = await Promise.all([run("one"), run("two")]);
  expect(heard).toEqual({ one: ["one_step", null], two: ["two_step", null] });
  expect(Object.keys(one.cost.scopes)).toEqual(["one_step"]);
});

it("stops hearing when the run fails, and passes the failure on", async () => {
  const heard: (string | null)[] = [];
  await expect(
    followProcessCostScopes(
      (scope) => heard.push(scope),
      () => withProcessCostScope("step", () => Promise.reject(new Error("stopped"))),
    ),
  ).rejects.toThrow("stopped");
  await withProcessCostScope("later", async () => undefined);
  expect(heard).toEqual(["step", null]);
});

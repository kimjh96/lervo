import { afterEach, expect, it } from "vitest";

import {
  observeProcessCost,
  openProcessCostScopes,
  watchOpenProcessCostScopes,
  withProcessCostScope,
} from "../src/process-cost-observation.js";

const closes: (() => void)[] = [];
afterEach(() => {
  for (const close of closes.splice(0)) close();
});

function watched(): void {
  closes.push(watchOpenProcessCostScopes());
}

/** A promise the test settles, standing for an await that has not ended. */
function pending() {
  let end!: () => void;
  let fail!: (error: Error) => void;
  const promise = new Promise<void>((resolve, reject) => {
    end = resolve;
    fail = reject;
  });
  return { promise, end, fail };
}

const names = () => openProcessCostScopes().scopes.map((scope) => scope.scope);

it("lists nothing when nothing watches, so an unwatched process keeps no open runs", async () => {
  const work = pending();
  const run = withProcessCostScope("knowledge_delivery", () => work.promise);
  expect(openProcessCostScopes()).toEqual({ scopes: [], omitted: 0 });
  work.end();
  await run;
});

it("names the nested scope an unfinished await waits in, with its parents, oldest first", async () => {
  watched();
  const rules = pending();
  const delivery = withProcessCostScope("knowledge_delivery", async () => {
    await withProcessCostScope("open_store", async () => undefined);
    await withProcessCostScope("rules", () => rules.promise);
  });
  await new Promise((settled) => setTimeout(settled, 25));
  const { scopes, omitted } = openProcessCostScopes();
  // The settled step is gone; the step still awaited is listed under its parent.
  expect(scopes.map((scope) => scope.scope)).toEqual([
    "knowledge_delivery",
    "knowledge_delivery/rules",
  ]);
  expect(scopes.every((scope) => scope.count === 1)).toBe(true);
  expect(scopes[0]!.ageMilliseconds).toBeGreaterThanOrEqual(scopes[1]!.ageMilliseconds);
  expect(scopes[1]!.ageMilliseconds).toBeGreaterThanOrEqual(20);
  expect(omitted).toBe(0);
  rules.end();
  await delivery;
  expect(names()).toEqual([]);
});

it("counts concurrent runs of one scope and ages them by the oldest", async () => {
  watched();
  const first = pending();
  const second = pending();
  const a = withProcessCostScope("work_change", () => first.promise);
  await new Promise((settled) => setTimeout(settled, 20));
  const b = withProcessCostScope("work_change", () => second.promise);
  const [scope] = openProcessCostScopes().scopes;
  expect(scope).toMatchObject({ scope: "work_change", count: 2 });
  expect(scope!.ageMilliseconds).toBeGreaterThanOrEqual(15);
  first.end();
  await a;
  expect(openProcessCostScopes().scopes).toMatchObject([{ scope: "work_change", count: 1 }]);
  second.end();
  await b;
  expect(names()).toEqual([]);
});

it("closes a scope whose run rejects or throws", async () => {
  watched();
  const work = pending();
  const run = withProcessCostScope("rejects", () => work.promise);
  expect(() =>
    withProcessCostScope("throws", () => {
      throw new Error("thrown");
    }),
  ).toThrow("thrown");
  expect(names()).toEqual(["rejects"]);
  work.fail(new Error("rejected"));
  await expect(run).rejects.toThrow("rejected");
  expect(names()).toEqual([]);
});

it("lists at most the limit, the longest-running first, and counts the rest", async () => {
  watched();
  const work = pending();
  const runs: Promise<void>[] = [];
  for (const name of ["a", "b", "c"]) {
    runs.push(withProcessCostScope(name, () => work.promise));
    await new Promise((settled) => setTimeout(settled, 5));
  }
  expect(openProcessCostScopes(2)).toMatchObject({
    scopes: [{ scope: "a" }, { scope: "b" }],
    omitted: 1,
  });
  work.end();
  await Promise.all(runs);
});

it("stops listing once the last watcher closes, and starts again with a new one", async () => {
  const close = watchOpenProcessCostScopes();
  const work = pending();
  const before = withProcessCostScope("before", () => work.promise);
  close();
  close();
  expect(names()).toEqual([]);
  const unwatched = withProcessCostScope("unwatched", () => work.promise);
  watched();
  const after = withProcessCostScope("after", () => work.promise);
  expect(names()).toEqual(["after"]);
  work.end();
  await Promise.all([before, unwatched, after]);
  expect(names()).toEqual([]);
});

it("does not tally cost for a watched scope while nothing observes cost", async () => {
  watched();
  await withProcessCostScope("watched_only", async () => undefined);
  const observation = observeProcessCost();
  closes.push(() => observation.close());
  await withProcessCostScope("observed", async () => undefined);
  expect(Object.keys(observation.snapshot().scopes)).toEqual(["observed"]);
});

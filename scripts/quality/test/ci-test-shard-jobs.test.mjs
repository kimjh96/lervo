import { expect, it } from "vitest";

import {
  CI_TEST_SHARD_COUNT,
  CI_TEST_SHARD_JOB,
  ciTestShardJobName,
  holdsEveryCiTestShard,
} from "../lib/ci-test-shard-jobs.mjs";

const names = (count) =>
  Array.from({ length: count }, (_, index) => ciTestShardJobName(index + 1, count));

it("names the shards of the current matrix and matches any count", () => {
  expect(ciTestShardJobName(2)).toBe(`Tests (shard 2/${CI_TEST_SHARD_COUNT})`);
  expect(CI_TEST_SHARD_JOB.exec("Tests (shard 3/4)")?.slice(1)).toEqual(["3", "4"]);
  expect(CI_TEST_SHARD_JOB.test("Tests (shard 3/4) rerun")).toBe(false);
});

it("holds a matrix only when every shard of one count succeeded", () => {
  expect(holdsEveryCiTestShard(new Set(names(CI_TEST_SHARD_COUNT)))).toBe(true);
  // A run from before a shard count change is judged by the matrix it ran.
  expect(holdsEveryCiTestShard([...names(4), "ESLint and Prettier"])).toBe(true);
  for (const succeeded of [
    [],
    ["ESLint and Prettier"],
    names(CI_TEST_SHARD_COUNT).slice(1),
    [...names(4), ...names(6).slice(4)],
    [...names(4), ...names(6)],
    [undefined, ...names(2).slice(1)],
  ])
    expect(holdsEveryCiTestShard(succeeded)).toBe(false);
});

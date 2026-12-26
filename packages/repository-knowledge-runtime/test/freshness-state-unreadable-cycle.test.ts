import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import { afterEach, expect, it } from "vitest";

import {
  FRESHNESS_CANDIDATE_ROOT,
  FRESHNESS_CYCLE_PATH,
  FRESHNESS_HOLD_ROOT,
  readFreshnessCycleState,
} from "../src/freshness-state-store.js";
import { readSetAsidePrivateRecords } from "../src/private-record-set-aside.js";
import { freshnessFixture } from "./freshness-fixture.js";

const fixtures: Awaited<ReturnType<typeof freshnessFixture>>[] = [];
afterEach(async () => {
  for (const f of fixtures.splice(0)) {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true });
  }
});

it("goes on with a cycle whose state does not read, and keeps every file of it whole", async () => {
  const f = await freshnessFixture();
  fixtures.push(f);
  const paths = [
    FRESHNESS_CYCLE_PATH,
    `${FRESHNESS_CANDIDATE_ROOT}/aa/kfresh_${"a".repeat(24)}.json`,
    `${FRESHNESS_HOLD_ROOT}/${"b".repeat(32)}.json`,
  ];
  for (const path of paths) {
    await mkdir(dirname(resolve(f.root, path)), { recursive: true });
    await writeFile(resolve(f.root, path), `{broken ${path}`);
  }
  expect(await f.cycle()).toMatchObject({ status: "completed" });
  const kept = await readSetAsidePrivateRecords(f.root, new Date());
  expect(kept.map(({ path, reason }) => ({ path, reason }))).toEqual(
    expect.arrayContaining(paths.map((path) => ({ path, reason: "json" }))),
  );
  expect(kept).toHaveLength(paths.length);
  for (const { path, keptAt } of kept)
    expect(await readFile(resolve(f.root, keptAt), "utf8")).toBe(`{broken ${path}`);
  expect((await readFreshnessCycleState(f.root)).lastCycleAt).not.toBeNull();
});

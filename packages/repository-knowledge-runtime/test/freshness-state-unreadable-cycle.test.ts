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

it("leaves an unreadable state where it is while freshness is off, as its notice says", async () => {
  const f = await freshnessFixture();
  fixtures.push(f);
  // The fixture writes the policy as one JSON line, which YAML reads as a flow mapping.
  const policy = ".lervo/knowledge/policy.yaml";
  const written = JSON.parse(await f.read(policy)) as Record<string, unknown>;
  await f.write(policy, JSON.stringify({ ...written, documentFreshness: { enabled: false } }));
  await mkdir(dirname(resolve(f.root, FRESHNESS_CYCLE_PATH)), { recursive: true });
  await writeFile(resolve(f.root, FRESHNESS_CYCLE_PATH), "{broken");
  expect(await f.cycle()).toEqual({ status: "disabled" });
  expect(await readFile(resolve(f.root, FRESHNESS_CYCLE_PATH), "utf8")).toBe("{broken");
  expect(await readSetAsidePrivateRecords(f.root, new Date())).toEqual([]);
  await expect(readFreshnessCycleState(f.root)).rejects.toMatchObject({
    code: "freshness_state_unreadable",
    message: expect.stringContaining("While the knowledge policy turns freshness off, none runs"),
  });
});

import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, expect, it, vi } from "vitest";

import { CAS_RETENTION_OBSERVATION } from "../src/cas-retention-files.js";
import * as state from "../src/cas-retention-state.js";
import { fullCycleRetentionSlice } from "../src/full-cycle-retention-slice.js";
import { workerCycleBoundaries } from "../src/worker-cycle-boundaries.js";
import type { KnowledgeWorkerCycleInput } from "../src/worker-cycle-contract.js";
import { retentionFixture } from "./cas-retention-fixture.js";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const dispose of cleanup.splice(0)) await dispose();
});

/** A repository with an artifact to remove, and the slice a full cycle runs on it. */
async function cycle() {
  const f = await retentionFixture();
  const admissionDirectory = await mkdtemp(resolve(tmpdir(), "lervo-full-cycle-retention-"));
  cleanup.push(f.dispose, () => rm(admissionDirectory, { recursive: true, force: true }));
  const { obsolete } = await f.settled("full-cycle");
  const seen: string[] = [];
  const input: KnowledgeWorkerCycleInput = {
    storage: f.storage,
    workerId: "full-cycle-retention",
    provider: "claude",
    admissionDirectory,
    onBoundary: () => void seen.push("boundary"),
  };
  const liveWorkPending = async () => {
    seen.push("asked");
    return false;
  };
  const run = () =>
    fullCycleRetentionSlice(
      input,
      liveWorkPending,
      new AbortController().signal,
      workerCycleBoundaries(input).at,
    );
  return { f, obsolete, seen, run };
}

it("tells a boundary each time retention asks whether to yield", async () => {
  const { f, obsolete, seen, run } = await cycle();
  await run();
  expect(await f.artifacts.has(obsolete.uri)).toBe(false);
  const asked = seen.filter((entry) => entry === "asked").length;
  expect(asked).toBeGreaterThan(1);
  expect(seen).toEqual(Array.from({ length: asked }, () => ["boundary", "asked"]).flat());
});

it("lets the cycle go on when retention fails, and records why", async () => {
  const { f, run } = await cycle();
  const observation = resolve(f.storage.paths.knowledgeState, CAS_RETENTION_OBSERVATION);
  const write = state.writeRetentionProjection;
  // The disk is full for the pass's own observation, and has room again for the failure's record.
  let full = true;
  vi.spyOn(state, "writeRetentionProjection").mockImplementation(async (path, value) => {
    if (full && path === observation) {
      full = false;
      throw Object.assign(new Error("no space left on device"), { code: "ENOSPC" });
    }
    return write(path, value);
  });
  await expect(run()).resolves.toBeUndefined();
  expect(full).toBe(false);
  expect(JSON.parse(await readFile(observation, "utf8"))).toMatchObject({
    status: "unavailable",
    failure: "no_space",
    remaining: false,
  });
});

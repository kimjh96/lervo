import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ProjectStorage } from "@lervo/project-storage";
import { afterEach, expect, it } from "vitest";

import {
  readRepositoryWatchIssues,
  repositoryWatchReporter,
} from "../src/repository-watch-state.js";
import { wireResidentWakes } from "../src/resident-wakes.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

it("clears the Hub wait issues an earlier release left when a resident starts (ADR-0694)", async () => {
  const root = await mkdtemp(join(tmpdir(), "lervo-resident-wakes-"));
  roots.push(root);
  // Records of this live process, so only an explicit clear removes them.
  for (const code of [
    "hub_knowledge_changes_unavailable",
    "hub_runtime_changes_unavailable",
    "hub_upgrade_required",
    "repository_watch_unavailable",
  ] as const)
    await repositoryWatchReporter(root, code).failed(
      Object.assign(new Error("stale"), { code: "ENOSPC" }),
    );
  expect(await readRepositoryWatchIssues(root)).toHaveLength(4);

  const wakes = wireResidentWakes({
    storage: { paths: { repositoryRoot: root } } as ProjectStorage,
    subscribe: () => () => undefined,
    ownsQueue: () => true,
    projection: false,
    onChange: () => undefined,
    onProjectionInput: () => undefined,
    onHoldStore: () => undefined,
    onOwnerFence: () => undefined,
  });
  await wakes.stop();

  // A wake source that still exists keeps its own record until its watch arms.
  expect((await readRepositoryWatchIssues(root)).map((issue) => issue.code)).toEqual([
    "repository_watch_unavailable",
  ]);
});

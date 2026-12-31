import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { openProjectStorage } from "@lervo/project-storage";
import { afterEach, expect, it } from "vitest";

import { prefetchRepositoryHealth } from "../src/repository-health-prefetch.js";
import { readTurnGovernance } from "../src/turn-governance-record.js";

let root: string | undefined;
afterEach(async () => {
  if (root !== undefined) await rm(root, { recursive: true, force: true });
});

it("still publishes health when the turn checks cannot be opened or moved aside", async () => {
  root = await mkdtemp(resolve(tmpdir(), "lervo-health-governance-"));
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_healthgovernanc" }));
  await (await openProjectStorage(root)).close();
  // A directory where the record belongs, and a file where a record that does not read is kept.
  await mkdir(resolve(root, ".lervo/state/turn-governance.json"), { recursive: true });
  await mkdir(resolve(root, ".lervo/state/knowledge"), { recursive: true });
  await writeFile(resolve(root, ".lervo/state/knowledge/set-aside"), "not a folder");
  await expect(readTurnGovernance(root)).rejects.toThrow();

  const result = await prefetchRepositoryHealth(root);

  expect(result.repository.revision).not.toBeNull();
  expect(result.failure).toBeNull();
});

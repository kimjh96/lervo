import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, expect, it } from "vitest";

import { applyInitPlan, createInitPlan } from "@lervo/project";

import { readRecordedKnowledgeLifecycle } from "../src/terminal-knowledge-lifecycle-cache.js";
import { recordRepositoryKnowledgeLifecycle } from "../src/terminal-knowledge-lifecycle-inspection.js";
import { captureTerminalRepositorySnapshot } from "../src/terminal-repository-snapshot.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

it("tells a recording the files moved past from one that was kept (ADR-0923)", async () => {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-lifecycle-recording-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_lifecycle_recording" }));
  const { revision: before } = await captureTerminalRepositorySnapshot(root);
  await writeFile(resolve(root, "changed.md"), "# Changed\n\nWhile the inspection ran.\n");

  // The revision the refresh captured is no longer the repository's: nothing is kept.
  expect(await recordRepositoryKnowledgeLifecycle(root, before, () => undefined)).toBe(
    "repository_changed",
  );
  expect(await readRecordedKnowledgeLifecycle({ root, repositoryRevision: before })).toBeNull();

  const { revision } = await captureTerminalRepositorySnapshot(root);
  expect(await recordRepositoryKnowledgeLifecycle(root, revision, () => undefined)).toBe(
    "recorded",
  );
  expect(
    await readRecordedKnowledgeLifecycle({ root, repositoryRevision: revision }),
  ).toMatchObject({ current: true });
});

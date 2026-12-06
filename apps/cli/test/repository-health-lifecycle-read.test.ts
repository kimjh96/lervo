import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { openProjectStorage } from "@lervo/project-storage";
import { afterEach, expect, it, vi } from "vitest";

const reads = vi.hoisted(() => ({ count: 0 }));
vi.mock("../src/terminal-knowledge-lifecycle-cache.js", async (original) => {
  const actual = await original<typeof import("../src/terminal-knowledge-lifecycle-cache.js")>();
  return {
    ...actual,
    readTerminalKnowledgeLifecycleCacheEntry: vi.fn(
      (input: Parameters<typeof actual.readTerminalKnowledgeLifecycleCacheEntry>[0]) => {
        reads.count += 1;
        return actual.readTerminalKnowledgeLifecycleCacheEntry(input);
      },
    ),
  };
});

const { prefetchRepositoryHealth } = await import("../src/repository-health-prefetch.js");

let root: string | undefined;
afterEach(async () => {
  if (root !== undefined) await rm(root, { recursive: true, force: true });
});

// The health projection takes the knowledge lifecycle from the attention report it builds. The
// prefetch also read the lifecycle cache on its own and handed the projection a value it never
// used (Bora on #1289, pli_38f60c46).
it("reads the lifecycle cache once per prefetch, through the attention report", async () => {
  root = await mkdtemp(resolve(tmpdir(), "lervo-health-lifecycle-"));
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_healthlifecycl" }));
  // The prefetch projects nothing without the repository's event store.
  await (await openProjectStorage(root)).close();
  await prefetchRepositoryHealth(root);
  expect(reads.count).toBe(1);
});

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, expect, it, vi } from "vitest";

import { runKnowledgeQuery } from "../src/knowledge-query-command.js";

const signals = vi.hoisted(() => [] as AbortSignal[]);
vi.mock("@lervo/repository-knowledge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@lervo/repository-knowledge")>();
  return {
    ...actual,
    queryRepositoryKnowledge: (input: Parameters<typeof actual.queryRepositoryKnowledge>[0]) => {
      if (input.signal !== undefined) signals.push(input.signal);
      return actual.queryRepositoryKnowledge(input);
    },
  };
});

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

it("queries repository knowledge under the preparation host's signal", async () => {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-query-signal-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_querysignal" }));
  let errors = "";
  const code = await runKnowledgeQuery(["--json", "signal"], {
    cwd: root,
    stdout: () => undefined,
    stderr: (text) => {
      errors += text;
    },
  });
  expect(code, errors).toBe(0);
  // The host aborts the signal once the preparation answered, so a query past its deadline stops.
  expect(signals).toHaveLength(1);
  expect(signals[0]!.aborted).toBe(true);
});

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import {
  canonicalHash,
  contentId,
  identifySearchQuery,
  SearchEvaluationEngineRegistry,
} from "@lervo/search";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  prepareManagedOperationalSearchContext,
  prepareManagedSearchContext,
} from "../src/index.js";

const roots: string[] = [];
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const engine = { id: "lexical", version: 2 } as const;
const adapterBuildId = contentId("sebuild", { adapter: "managed-operational-abort-fixture" });
const productDefault = {
  qualificationId: `spqual_${"c".repeat(24)}`,
  candidateId: "lexical-v2",
  engine,
  adapterBuildId,
};
// The retrieval budget's default deadline; the index finishes building 10s after it.
const DEADLINE_MS = 30000;
const BUILD_MS = DEADLINE_MS + 10000;

/** An engine whose index takes longer to build than the deadline allows, and counts searches. */
function slowEngine() {
  let started = (): void => undefined;
  const steps = {
    searches: 0,
    building: new Promise<void>((resolve) => {
      started = resolve;
    }),
  };
  const registry = new SearchEvaluationEngineRegistry([
    {
      candidateId: "lexical-v2",
      engine: {
        engine,
        adapterBuildId,
        async buildIndex() {
          started();
          await new Promise((settle) => setTimeout(settle, BUILD_MS));
          const indexId = contentId("sidx", { engine, corpus: [] });
          return {
            engine,
            indexId,
            search(query: string, limit: number) {
              steps.searches += 1;
              return {
                schemaVersion: 1 as const,
                engine,
                indexId,
                ...identifySearchQuery(query),
                requestedLimit: limit,
                hits: [],
                resultSetHash: canonicalHash([]),
              };
            },
          };
        },
      },
    },
  ]);
  return { steps, registry };
}

async function repository(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-managed-operational-abort-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_managed_operational_abort" }));
  return root;
}

const preparations = {
  "conversation operational search": prepareManagedOperationalSearchContext,
  "managed search context": prepareManagedSearchContext,
} as const;

describe("managed operational search past its retrieval deadline", () => {
  for (const [name, prepare] of Object.entries(preparations)) {
    it(`${name}: searches nothing after the deadline rejects the preparation`, async () => {
      const root = await repository();
      const { steps, registry } = slowEngine();
      vi.useFakeTimers();
      const preparation = prepare({
        repositoryRoot: root,
        projectId: "prj_managed_operational_abort",
        query: "operational abort",
        fallbackQuery: "operational abort",
        observedAt: new Date("2026-12-18T00:00:00.000Z"),
        registry,
        productDefault,
      });
      const rejected = expect(preparation).rejects.toMatchObject({
        code: "context_budget_exceeded",
      });
      await steps.building;
      await vi.advanceTimersByTimeAsync(DEADLINE_MS);
      await rejected;
      await vi.advanceTimersByTimeAsync(BUILD_MS);
      expect(steps.searches).toBe(0);
    });
  }
});

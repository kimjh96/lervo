// The resident's own rule review, cut while a question's call runs: it asks nothing more in that
// turn, and the question it was asking is not held back as a failed one. Only the provider process,
// the host admission database, and the delegation are stood in for.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { openKnowledgeStoreStorage, openProjectStorage } from "@lervo/project-storage";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { runKnowledgeRuleReviewCycle } from "../src/knowledge-rule-review-cycle.js";
import { readKnowledgeRuleReviewState } from "../src/knowledge-rule-review-state.js";
import { reviewScene, ruleId, ruleText } from "./knowledge-rule-review-fixture.js";

const provider = vi.hoisted(() => ({ calls: 0, stop: new AbortController() }));
vi.mock("../src/provider-admission.js", () => ({
  acquireKnowledgeProviderAdmission: async () => ({
    observationHash: `sha256:${"0".repeat(64)}`,
    release: async () => {},
  }),
}));
vi.mock("../src/background-provider.js", () => ({
  admittedBackgroundContext: async (context: unknown) => context,
  backgroundProviderOptions: () => ({}),
}));
vi.mock("../src/change-review-host.js", () => ({ knowledgeReviewCallCeiling: vi.fn() }));
vi.mock("@lervo/repository-knowledge-compiler", async (original) => ({
  ...(await original<object>()),
  createNoCapabilityProviderJsonRunner: async () => ({
    resolve: async () => {
      provider.calls += 1;
      provider.stop.abort();
      throw new Error("The provider process was ended.");
    },
  }),
}));

const roots: string[] = [];
let home = "";
beforeEach(async () => {
  home = await mkdtemp(resolve(tmpdir(), "lervo-rule-review-cut-"));
  roots.push(home);
  vi.stubEnv("LERVO_USER_STATE_DIRECTORY", home);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const at = (hour: number) => new Date(Date.UTC(2026, 5, 3, hour)).toISOString();

it("asks nothing more in a turn that was cut, and marks no question failed", async () => {
  const scene = await reviewScene(roots, home);
  const letters = ["a", "b", "c", "d"];
  for (const [hour, letter] of letters.entries())
    await scene.state(ruleId(letter), ruleText(`Rule ${letter}`, `Do ${letter}.`), at(hour));
  const pairs = [
    ["a", "b"],
    ["c", "d"],
  ] as const;
  await scene.cycle(
    {
      survey: () => ({
        schemaVersion: 1,
        overlaps: pairs.map(([first, second]) => ({
          first: ruleId(first),
          second: ruleId(second),
          relation: "contradicts",
        })),
        endings: [],
      }),
    },
    at(10),
  );

  const storage = await openProjectStorage(scene.root);
  try {
    const result = await runKnowledgeRuleReviewCycle(
      {
        storage,
        provider: "claude",
        signal: provider.stop.signal,
        liveWorkPending: async () => false,
        now: () => new Date(at(11)),
      },
      { openStore: (root) => openKnowledgeStoreStorage(root, { home }) },
    );
    expect(result).toMatchObject({ status: "completed", changed: 0, waiting: pairs.length });
  } finally {
    await storage.close();
  }
  expect(provider.calls).toBe(1);
  const { overlaps } = await readKnowledgeRuleReviewState(scene.root);
  expect(overlaps.map(({ checked }) => checked)).toEqual([null, null]);
});

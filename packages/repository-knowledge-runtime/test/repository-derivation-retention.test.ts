import { appendFile, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DocumentDerivations } from "@lervo/repository-knowledge";

import { cycleScopedConvergenceDiscovery } from "../src/baseline.js";
import { repositoryDerivationRetention } from "../src/repository-derivation-retention.js";
import { fixture } from "./fixture.js";

const derived = vi.hoisted(() => ({ computed: 0, asked: 0, settled: 0, failAfterCurrency: false }));

vi.mock("@lervo/repository-knowledge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@lervo/repository-knowledge")>();
  return {
    ...actual,
    documentDerivations: (): DocumentDerivations => {
      const held = actual.documentDerivations();
      return {
        derive: (kind, key, compute) => {
          derived.asked += 1;
          return held.derive(kind, key, () => {
            derived.computed += 1;
            return compute();
          });
        },
        settle: () => {
          derived.settled += 1;
          held.settle();
        },
      };
    },
    inspectRepositoryKnowledgeCurrency: async (
      ...args: Parameters<typeof actual.inspectRepositoryKnowledgeCurrency>
    ) => {
      const currency = await actual.inspectRepositoryKnowledgeCurrency(...args);
      if (derived.failAfterCurrency) throw new Error("the inspection ended early");
      return currency;
    },
  };
});

const fixtures: Awaited<ReturnType<typeof fixture>>[] = [];
afterEach(async () => {
  Object.assign(derived, { computed: 0, asked: 0, settled: 0, failAfterCurrency: false });
  for (const f of fixtures.splice(0)) {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

describe("the derivations kept for each repository", () => {
  it("gives one repository the same derivations however its root is written", () => {
    const retention = repositoryDerivationRetention();
    expect(retention.of("/a/b")).toBe(retention.of("/a/c/../b/"));
    expect(retention.of("/a/c")).not.toBe(retention.of("/a/b"));
  });

  it("drops the repository used longest ago past eight", () => {
    const retention = repositoryDerivationRetention();
    const [first, second] = [retention.of("/r/1"), retention.of("/r/2")];
    for (let index = 3; index <= 8; index += 1) retention.of(`/r/${index}`);
    expect(retention.of("/r/1")).toBe(first);
    retention.of("/r/9");
    expect(retention.of("/r/1")).toBe(first);
    expect(retention.of("/r/2")).not.toBe(second);
  });

  it("derives in a later cycle only what an edit reached", { timeout: 60_000 }, async () => {
    const f = await fixture(true);
    fixtures.push(f);
    const discover = () => cycleScopedConvergenceDiscovery(f.root, f.events, f.artifacts)();
    await discover();
    const first = derived.computed;
    expect(derived.settled).toBeGreaterThan(0);

    await appendFile(resolve(f.root, "docs/specs/runtime.md"), "\nAn edit between cycles.\n");
    Object.assign(derived, { computed: 0, asked: 0 });
    await discover();
    expect(derived.asked).toBeGreaterThan(derived.computed);
    expect(derived.computed).toBeGreaterThan(0);
    // The document's references, its own concept, and the concept of its category.
    expect(derived.computed).toBeLessThanOrEqual(3);
    expect(first).toBeGreaterThan(3);
  });

  it("drops nothing after an observation that did not finish", { timeout: 60_000 }, async () => {
    const f = await fixture(true);
    fixtures.push(f);
    derived.failAfterCurrency = true;
    await expect(cycleScopedConvergenceDiscovery(f.root, f.events, f.artifacts)()).rejects.toThrow(
      "the inspection ended early",
    );
    expect(derived.settled).toBe(0);
  });
});

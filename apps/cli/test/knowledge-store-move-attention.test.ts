import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { beforeEach, expect, it, vi } from "vitest";

import {
  knowledgeConvergenceAttentionItems,
  readKnowledgeConvergenceAttention,
} from "../src/knowledge-convergence-attention.js";
import { knowledgeStoreMovePending } from "../src/knowledge-store-move-attention.js";

// The two readings are their owners' contracts; here they only decide whether the item shows.
const reading = vi.hoisted(() => ({
  store: "repository" as "repository" | "store",
  policy: "repository" as "repository" | "store",
}));
vi.mock("@lervo/repository-knowledge", async (original) => ({
  ...(await original<typeof import("@lervo/repository-knowledge")>()),
  loadRepositoryKnowledgeAuthority: async () => reading.policy,
}));
vi.mock("../src/knowledge-host-authority.js", () => ({
  storeRecordedAuthority: async () => reading.store,
  storeRecordsMove: async () => false,
}));

beforeEach(() => Object.assign(reading, { store: "repository", policy: "repository" }));

// Nothing delegated background work for this path: its owner rules wait for the move all the same.
it("waits for the move where nothing moved, delegated or not", async () => {
  expect(await knowledgeStoreMovePending("/repository")).toBe(true);
});

it("does not ask for a move the store recorded, nor on a host whose store is empty", async () => {
  reading.store = "store";
  expect(await knowledgeStoreMovePending("/repository")).toBe(false);
  Object.assign(reading, { store: "repository", policy: "store" });
  expect(await knowledgeStoreMovePending("/repository")).toBe(false);
});

it("carries the wait from the reading to the attention list, and drops it after the move", async () => {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-store-move-"));
  try {
    const codes = async () =>
      knowledgeConvergenceAttentionItems(await readKnowledgeConvergenceAttention(root)).map(
        (item) => ("findingCode" in item ? item.findingCode : item.kind),
      );
    expect(await codes()).toContain("knowledge_store_migration_pending");
    reading.store = "store";
    expect(await codes()).not.toContain("knowledge_store_migration_pending");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

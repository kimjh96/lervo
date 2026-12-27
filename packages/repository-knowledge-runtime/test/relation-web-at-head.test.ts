import { rm } from "node:fs/promises";
import { resolve } from "node:path";

import { readRelationWebStore, RELATION_WEB_STATE_PATH } from "@lervo/repository-knowledge";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const refreshes = vi.hoisted(() => ({ count: 0, fail: false }));
vi.mock("@lervo/repository-knowledge", async (original) => {
  const actual = await original<typeof import("@lervo/repository-knowledge")>();
  return {
    ...actual,
    refreshRelationWeb: async (...args: Parameters<typeof actual.refreshRelationWeb>) => {
      refreshes.count += 1;
      return refreshes.fail
        ? { status: "stale", code: "relation_web_stale", message: "failed", web: null }
        : actual.refreshRelationWeb(...args);
    },
  };
});

import { relationWebAtHead } from "../src/relation-web-at-head.js";
import { freshnessFixture, type FreshnessFixture } from "./freshness-fixture.js";

const now = new Date("2026-11-02T00:00:00.000Z");
let f: FreshnessFixture;
beforeEach(async () => {
  refreshes.count = 0;
  refreshes.fail = false;
  f = await freshnessFixture();
});
afterEach(async () => {
  await f.storage.close();
  await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

it("rebuilds the web only when the checkout is at another commit than the stored one", async () => {
  const root = f.storage.paths.repositoryRoot;
  const stored = () => readRelationWebStore(resolve(root, RELATION_WEB_STATE_PATH));
  await f.write("docs/specs/first.md", "# First\n");
  await f.commit("first");
  expect(await relationWebAtHead(root, now)).toBe(true);
  const built = refreshes.count;
  expect(await relationWebAtHead(root, now)).toBe(true);
  expect(refreshes.count).toBe(built);

  await f.write("docs/specs/second.md", "# Second\n");
  await f.commit("second");
  refreshes.fail = true;
  expect(await relationWebAtHead(root, now)).toBe(false);
  expect(stored()?.documents.has("docs/specs/second.md")).toBe(false);
  refreshes.fail = false;
  expect(await relationWebAtHead(root, now)).toBe(true);
  expect(stored()?.documents.has("docs/specs/second.md")).toBe(true);
});

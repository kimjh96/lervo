import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import { expect, it } from "vitest";

import { storeMemo } from "../src/knowledge-store-memo.js";

const store = (directory?: string) => ({ directory }) as KnowledgeStoreStorage;

it("keeps a value per store directory across opens, and per open store without one", () => {
  const memo = storeMemo<number>();
  memo.set(store("/stores/a"), 1);
  expect(memo.get(store("/stores/a"))).toBe(1);
  expect(memo.get(store("/stores/b"))).toBeUndefined();
  const inMemory = store();
  memo.set(inMemory, 2);
  expect(memo.get(inMemory)).toBe(2);
  expect(memo.get(store())).toBeUndefined();
});

// A process opens one store per project it serves; beyond 16 the least recently used goes first.
it("keeps at most 16 directories, dropping the least recently used", () => {
  const memo = storeMemo<number>();
  for (let index = 0; index < 16; index += 1) memo.set(store(`/stores/${index}`), index);
  expect(memo.get(store("/stores/0"))).toBe(0);
  memo.set(store("/stores/16"), 16);
  expect(memo.get(store("/stores/1"))).toBeUndefined();
  expect(memo.get(store("/stores/0"))).toBe(0);
  expect(memo.get(store("/stores/16"))).toBe(16);
  memo.set(store("/stores/16"), 17);
  expect(memo.get(store("/stores/2"))).toBe(2);
  expect(memo.get(store("/stores/16"))).toBe(17);
});

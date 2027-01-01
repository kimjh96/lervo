// The work an entry names is looked up by its ID, so a pass reads no other record, however many the
// repository has kept (ADR-1071).
import {
  LayeredMap,
  type KeptMapRows,
  type LayerShape,
  type WorkRecord,
} from "@lervo/repository-knowledge";
import { describe, expect, it } from "vitest";

import { findWorkIn } from "../src/agent-memory-ground-track.js";

const SHAPE: LayerShape<WorkRecord> = { indexes: {}, links: {} };
const idOf = (n: number) => `pli_${n.toString(16).padStart(8, "0")}${"a".repeat(16)}`;
const recordOf = (itemId: string) => ({ itemId, state: "done" }) as WorkRecord;

/** `count` records as rows by key, whose whole read throws, with the rows read counted. */
function kept(count: number, more: readonly string[] = []) {
  const keys = [...Array.from({ length: count }, (_, n) => idOf(n)), ...more];
  const places = new Map(keys.map((key, position) => [key, position]));
  const read = { rows: 0 };
  const rows: KeptMapRows<WorkRecord> = {
    size: keys.length,
    nextPosition: keys.length,
    get: (key) => {
      const position = places.get(key);
      if (position === undefined) return undefined;
      read.rows += 1;
      return { key, value: recordOf(key), position };
    },
    rows: () => {
      throw new Error("Every record was read.");
    },
    members: () => [],
    linked: () => [],
    linkedFrom: () => [],
    prefixed: (prefix) => keys.filter((key) => key.startsWith(prefix)),
  };
  return { ledger: { records: LayeredMap.over(SHAPE, rows) }, read };
}

describe("the work records that memory names", () => {
  it("are the only ones read, each once, in a small repository and a large one", () => {
    const names = [idOf(3), idOf(7).slice(0, 12), "pli_ffffffff"];
    const reads = [20, 5_000].map((count) => {
      const { ledger, read } = kept(count);
      const find = findWorkIn(ledger);
      for (const name of [...names, ...names]) find(name);
      return read.rows;
    });
    expect(reads).toEqual([2, 2]);
  });

  it("are found whole or by the start of the ID, and not when two begin alike", () => {
    const alike = `${idOf(1).slice(0, 20)}${"b".repeat(8)}`;
    const find = findWorkIn(kept(5, [alike]).ledger);
    expect(find(idOf(2))?.itemId).toBe(idOf(2));
    expect(find(idOf(2).slice(0, 12))?.itemId).toBe(idOf(2));
    expect(find(idOf(1).slice(0, 12))).toBeNull();
    expect(find(alike)?.itemId).toBe(alike);
    expect(find(idOf(9))).toBeNull();
  });
});

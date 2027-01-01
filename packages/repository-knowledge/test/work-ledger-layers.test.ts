// ADR-0826: a map read as kept rows answers a link from the values the keys hold now, not from the
// link rows a keep wrote: those stay when a value changes, so each one is checked again.
import { describe, expect, it } from "vitest";

import { LayeredMap, type KeptMapRows, type KeptRow, type LayerShape } from "../src/index.js";

interface Value {
  readonly to: string;
}

const LINK = "to";
const SHAPE: LayerShape<Value> = { indexes: {}, links: { [LINK]: (value) => value.to } };

/** Kept rows whose link rows still name each key's `linkedAt`, whatever its value names now. */
function keptRows(rows: readonly (KeptRow<Value> & { linkedAt: string })[]): KeptMapRows<Value> {
  const byKey = new Map(rows.map((row) => [row.key, row]));
  const linkedAt = (wanted: (target: string) => boolean): string[] =>
    rows
      .filter((row) => wanted(row.linkedAt))
      .toSorted((a, b) => (a.linkedAt < b.linkedAt ? -1 : a.linkedAt > b.linkedAt ? 1 : 0))
      .map((row) => row.key);
  return {
    size: rows.length,
    nextPosition: rows.length,
    get: (key) => byKey.get(key),
    rows: () => {
      throw new Error("A link was answered by reading every row.");
    },
    members: () => [],
    linked: (_link, target) => linkedAt((at) => at === target),
    linkedFrom: (_link, from) => linkedAt((at) => at >= from),
    prefixed: (prefix) => rows.map(({ key }) => key).filter((key) => key.startsWith(prefix)),
  };
}

describe("links of a map kept as rows", () => {
  it("leaves out a kept key whose value moved away from the target a link row still names", () => {
    const map = LayeredMap.over(
      SHAPE,
      keptRows([
        { key: "moved", value: { to: "new" }, position: 0, linkedAt: "old" },
        { key: "stayed", value: { to: "old" }, position: 1, linkedAt: "old" },
        { key: "new-link", value: { to: "new" }, position: 2, linkedAt: "new" },
      ]),
    );

    expect(map.linked(LINK, "old")).toEqual([["stayed", { to: "old" }]]);
    expect(map.linked(LINK, "new")).toEqual([["new-link", { to: "new" }]]);
  });

  it("answers a range from each key's value now, kept or changed since", () => {
    const from = "2026-06-01";
    const map = LayeredMap.over(
      SHAPE,
      keptRows([
        { key: "kept-after", value: { to: "2026-07-01" }, position: 0, linkedAt: "2026-07-01" },
        { key: "moved-before", value: { to: "2026-01-01" }, position: 1, linkedAt: "2026-08-01" },
      ]),
    );
    map.set("set-before", { to: "2026-01-01" });
    map.set("set-after", { to: "2026-09-01" });

    expect(map.linkedFrom(LINK, from)).toEqual([
      ["kept-after", { to: "2026-07-01" }],
      ["set-after", { to: "2026-09-01" }],
    ]);
  });
});

describe("keys of a map kept as rows, by how they begin", () => {
  const row = (key: string, position: number) => ({
    ...{ key, value: { to: key }, position, linkedAt: key },
  });

  it("gives the kept keys and those changed since, in the map's order", () => {
    const map = LayeredMap.over(SHAPE, keptRows([row("ab2", 0), row("b1", 1), row("ab1", 2)]));
    map.set("ab3", { to: "new" });
    map.set("b2", { to: "new" });
    map.set("ab2", { to: "changed" });

    expect(map.prefixed("ab")).toEqual([
      ["ab2", { to: "changed" }],
      ["ab1", { to: "ab1" }],
      ["ab3", { to: "new" }],
    ]);
    map.delete("ab1");
    expect(map.prefixed("ab1")).toEqual([]);
  });
});

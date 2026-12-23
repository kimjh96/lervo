import { expect, it } from "vitest";

import type { GoverningIndex } from "../src/document-governing-index.js";
import { rankWithTaskCanon, taskCanonOf, type TaskCanon } from "../src/task-canon.js";
import type { KnowledgeQueryHit } from "../src/types.js";

const hit = (path: string) =>
  ({ path, score: 10, matchedTerms: [] }) as unknown as KnowledgeQueryHit;
const order = (
  ranked: readonly string[],
  canon: Partial<TaskCanon>,
  options: { unranked?: readonly string[]; limit?: number } = {},
) =>
  rankWithTaskCanon(
    ranked.map(hit),
    { named: [], nearby: [], ...canon },
    (path) => (options.unranked?.includes(path) ? hit(path) : undefined),
    options.limit ?? 20,
  ).map((item) => item.path);

const index = (entries: Record<string, string[]>): GoverningIndex => {
  const documents = [...new Set(Object.values(entries).flat())].sort();
  return {
    documents,
    entries: Object.fromEntries(
      Object.entries(entries).map(([path, names]) => [
        path,
        names.map((name) => documents.indexOf(name)).sort((left, right) => left - right),
      ]),
    ),
    truncated: [],
  };
};

/** Canon that names a broad directory, one narrow directory, and files below both. */
const repository = index({
  "packages/": ["docs/layout.md"],
  "packages/a/one.ts": ["docs/one.md"],
  "packages/a/two.ts": ["docs/two.md"],
  "packages/b/three.ts": ["docs/three.md"],
  "packages/b/four.ts": ["docs/four.md"],
  "engine/": ["docs/engine.md"],
  "engine/clock.ts": ["docs/clock.md"],
  "README.txt": ["docs/readme.md"],
});

it("tells a document that names a target from one that names only a directory above it", () => {
  const canon = taskCanonOf(repository, ["packages/a/one.ts", "packages/c/new.ts", "docs/spec.md"]);
  expect(canon.named).toEqual([
    { path: "docs/one.md", weight: 1 },
    { path: "docs/spec.md", weight: 1 },
  ]);
  expect(canon.nearby.map((document) => document.path)).toEqual(["docs/layout.md"]);
});

it("weighs a directory by how much it narrows what canon names", () => {
  const [broad] = taskCanonOf(repository, ["packages/c/new.ts"]).nearby;
  const [narrow] = taskCanonOf(repository, ["engine/new.ts"]).nearby;
  // 5 of the 8 named paths are in packages, 2 of 8 in engine.
  expect(broad!.weight).toBeCloseTo(1 - Math.log(5) / Math.log(8));
  expect(narrow!.weight).toBeCloseTo(1 - Math.log(2) / Math.log(8));
  // One target of two in a directory gives half of its weight.
  expect(taskCanonOf(repository, ["engine/new.ts", "other/x.ts"]).nearby[0]!.weight).toBeCloseTo(
    narrow!.weight / 2,
  );
});

it("treats a target that holds other named paths as a directory, and a leaf directory as named", () => {
  expect(taskCanonOf(repository, ["packages"]).named).toEqual([]);
  expect(taskCanonOf(repository, ["packages"]).nearby).toHaveLength(1);
  const leaf = index({ "scripts/": ["docs/scripts.md"], "src/a.ts": ["docs/a.md"] });
  expect(taskCanonOf(leaf, ["scripts"])).toEqual({
    named: [{ path: "docs/scripts.md", weight: 1 }],
    nearby: [],
  });
});

it("keeps better matches above a document that names only a broad directory", () => {
  const ranked = Array.from({ length: 20 }, (_, position) => `docs/match-${position}.md`);
  const canon = taskCanonOf(repository, ["packages/c/new.ts"]);
  const result = order(ranked, canon, { unranked: ["docs/layout.md"] });
  expect(result.slice(0, 5)).toEqual(ranked.slice(0, 5));
});

it("lifts a match whose narrow directory a document names", () => {
  const ranked = Array.from({ length: 20 }, (_, position) => `docs/match-${position}.md`);
  ranked[12] = "docs/engine.md";
  expect(order(ranked, taskCanonOf(repository, ["engine/new.ts"]))[0]).toBe("docs/engine.md");
});

it("puts up to five documents that name a target first: weight, then ranked order, then path", () => {
  const named = ["f", "c", "g", "e", "d"].map((name) => ({ path: `${name}.md`, weight: 1 }));
  const result = order(
    ["a.md", "b.md", "c.md", "d.md", "e.md", "f.md", "g.md"],
    {
      named: [...named, { path: "x.md", weight: 3 }, { path: "withheld.md", weight: 9 }],
    },
    { unranked: ["x.md"], limit: 6 },
  );
  expect(result).toEqual(["x.md", "c.md", "d.md", "e.md", "f.md", "a.md"]);
});

it("leaves out a nearby document the query may not return, and lists each document once", () => {
  const nearby = [
    { path: "withheld.md", weight: 1 },
    { path: "b.md", weight: 1 },
  ];
  expect(order(["a.md", "b.md"], { named: [{ path: "b.md", weight: 1 }], nearby })).toEqual([
    "b.md",
    "a.md",
  ]);
});

it("keeps the ranked list unchanged without canon", () => {
  expect(order(["b.md", "a.md"], {})).toEqual(["b.md", "a.md"]);
});

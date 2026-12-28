import { expect, it } from "vitest";

import type { GoverningIndexPart } from "../src/governing-store.js";
import { rankWithTaskCanon, taskCanonOf, type TaskCanon } from "../src/task-canon.js";
import type { KnowledgeQueryHit } from "../src/types.js";

const hit = (path: string) =>
  ({ path, score: 10, matchedTerms: [] }) as unknown as KnowledgeQueryHit;
const order = (
  ranked: readonly string[],
  canon: Partial<TaskCanon>,
  options: {
    unranked?: readonly string[];
    limit?: number;
    requested?: readonly string[];
  } = {},
) =>
  rankWithTaskCanon(
    ranked.map(hit),
    { named: [], nearby: [], ...canon },
    (path) => (options.unranked?.includes(path) ? hit(path) : undefined),
    options.limit ?? 20,
    options.requested,
  ).map((item) => item.path);

const index = (entries: Record<string, string[]>): GoverningIndexPart => {
  const paths = Object.keys(entries).map((path) => path.replace(/\/$/u, ""));
  const levels = paths.flatMap((path) =>
    path.split("/").map((_, at, segments) => segments.slice(0, at + 1).join("/")),
  );
  const below = (level: string) =>
    paths.filter((path) => path === level || path.startsWith(`${level}/`)).length;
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
    governed: {
      total: paths.length,
      within: Object.fromEntries(levels.map((level) => [level, below(level)])),
    },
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

it("does not count a sibling whose name only starts like the directory", () => {
  const siblings = index({ "app/": ["docs/app.md"], "app-old/x.ts": ["docs/old.md"] });
  expect(taskCanonOf(siblings, ["app/new.ts"]).nearby).toEqual([
    { path: "docs/app.md", weight: 1 },
  ]);
});

it("treats a target that holds other named paths as a directory, and a leaf directory as named", () => {
  expect(taskCanonOf(repository, ["packages"]).named).toEqual([]);
  expect(taskCanonOf(repository, ["packages"]).nearby).toHaveLength(1);
  expect(taskCanonOf(repository, ["packages/"])).toEqual(taskCanonOf(repository, ["packages"]));
  const leaf = index({ "scripts/": ["docs/scripts.md"], "src/a.ts": ["docs/a.md"] });
  expect(taskCanonOf(leaf, ["scripts"])).toEqual({
    named: [{ path: "docs/scripts.md", weight: 1 }],
    nearby: [],
  });
});

it("lets a broad directory pass only its share of the better matches", () => {
  const canon = taskCanonOf(repository, ["packages/c/new.ts"]);
  const placeOf = (rank: number | null) => {
    const ranked = Array.from({ length: 20 }, (_, position) => `docs/match-${position + 1}.md`);
    if (rank !== null) ranked[rank - 1] = "docs/layout.md";
    return order(ranked, canon, { unranked: ["docs/layout.md"] }).indexOf("docs/layout.md") + 1;
  };
  // The directory narrows by 0.23, so rank 7 counts as 5.4 and rank 10 as 7.7.
  expect([placeOf(3), placeOf(7), placeOf(10), placeOf(null)]).toEqual([3, 6, 8, 17]);
});

it("lifts a match whose narrow directory a document names", () => {
  const ranked = Array.from({ length: 20 }, (_, position) => `docs/match-${position}.md`);
  ranked[12] = "docs/engine.md";
  // The directory narrows by two thirds, so rank 13 counts as 4.3.
  expect(order(ranked, taskCanonOf(repository, ["engine/new.ts"]))[4]).toBe("docs/engine.md");
  const narrowest = { nearby: [{ path: "docs/engine.md", weight: 1 }] };
  expect(order(ranked, narrowest)[0]).toBe("docs/engine.md");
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

it("puts every document the request names first, and canon fills the first five with them", () => {
  const named = ["g1.md", "g2.md", "r2.md"].map((path) => ({ path, weight: 1 }));
  const requested = ["r1.md", "r2.md", "r3.md", "r4.md"];
  const unranked = [...requested, "g1.md", "g2.md"];
  expect(order(["a.md", "g2.md"], { named }, { unranked, requested })).toEqual([
    ...requested,
    "g2.md",
    "a.md",
  ]);
  const six = ["r1.md", "r2.md", "r3.md", "r4.md", "r5.md", "r6.md"];
  expect(order(["a.md"], { named }, { unranked: six, requested: six })).toEqual([...six, "a.md"]);
});

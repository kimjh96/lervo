import { beforeEach, expect, it, vi } from "vitest";

import { chooseNormalizationWork } from "../src/normalization-pending.js";

const holds = vi.hoisted(() => ({ paths: [] as string[], asked: [] as string[][] }));
vi.mock("../src/convergence-path-hold.js", () => ({
  convergenceHeldPaths: async ({ paths }: { paths: string[] }) => {
    holds.asked.push(paths);
    return paths
      .filter((path) => holds.paths.includes(path))
      .map((path) => ({ path, code: "path_leased" }));
  },
}));

beforeEach(() => {
  holds.paths = [];
  holds.asked = [];
});

const choose = (
  fresh: string[],
  regenerate: string[] = [],
  cursor = "",
  recentChanges: ReadonlyMap<string, number> | null = null,
) =>
  chooseNormalizationWork({
    repositoryRoot: "/repository",
    state: { obligationId: "kconv_1", stageData: { normalizationCursor: cursor } } as never,
    normalizationRoots: ["docs"],
    fresh,
    recentChanges,
    regenerate: new Map(regenerate.map((path) => [path, { attempt: 2, reasons: ["Why."] }])),
  });

it("leaves a held document out and keeps the rotation of the free ones", async () => {
  holds.paths = ["docs/c.md"];
  const work = await choose(["docs/d.md", "docs/a.md", "docs/c.md", "docs/b.md"], [], "docs/b.md");
  expect(work).toMatchObject({ regenerating: false, free: true });
  expect(work.paths).toEqual(["docs/d.md", "docs/a.md", "docs/b.md"]);
  expect(work.held.map(({ path }) => path)).toEqual(["docs/c.md"]);
  // One read answers for every document.
  expect(holds.asked).toHaveLength(1);
});

it("regenerates a free rejected document when every fresh one is held", async () => {
  holds.paths = ["docs/a.md"];
  const work = await choose(["docs/a.md"], ["docs/r.md"]);
  expect(work).toMatchObject({ regenerating: true, free: true, paths: ["docs/r.md"] });
});

it("chooses as without holds when every document is held", async () => {
  holds.paths = ["docs/a.md", "docs/r.md"];
  const work = await choose(["docs/a.md"], ["docs/r.md"]);
  expect(work).toMatchObject({ regenerating: false, free: false, paths: ["docs/a.md"] });
  expect(work.held).toHaveLength(2);
});

it("reports fresh documents outside the delegation before trying rejected ones", async () => {
  const work = await choose(["guides/x.md"], ["docs/r.md"]);
  expect(work).toMatchObject({ admitted: ["guides/x.md"], paths: [], free: false });
});

it("takes the documents changed most of late first, and the rest in their rotation", async () => {
  const changes = new Map([
    ["docs/a.md", 1],
    ["docs/d.md", 4],
    ["docs/gone.md", 9],
  ]);
  const paths = ["docs/a.md", "docs/b.md", "docs/c.md", "docs/d.md"];
  expect((await choose(paths, [], "docs/b.md", changes)).paths).toEqual([
    "docs/d.md",
    "docs/a.md",
    "docs/c.md",
    "docs/b.md",
  ]);
  // The one the last batch ended with gives way, so a document that stays pending holds nothing.
  expect((await choose(paths, [], "docs/d.md", changes)).paths.at(-1)).toBe("docs/d.md");
  // Unknown changes leave the rotation as it was.
  expect((await choose(paths, [], "docs/b.md")).paths).toEqual([
    "docs/c.md",
    "docs/d.md",
    "docs/a.md",
    "docs/b.md",
  ]);
});

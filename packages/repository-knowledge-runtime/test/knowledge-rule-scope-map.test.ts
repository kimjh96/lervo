import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { promisify } from "node:util";

import { afterEach, describe, expect, it } from "vitest";

import { knowledgeGlobMatch } from "@lervo/repository-knowledge";

import { knowledgeRuleScopeAreaFiles } from "../src/knowledge-rule-scope-area-files.js";
import { readKnowledgeRuleScopeRepository } from "../src/knowledge-rule-scope-map.js";

const run = promisify(execFile);
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function repositoryWith(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-rule-scope-map-"));
  roots.push(root);
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(resolve(root, path)), { recursive: true });
    await writeFile(resolve(root, path), content);
  }
  await run("git", ["-C", root, "init", "-q"]);
  await run("git", ["-C", root, "add", "."]);
  await run("git", [
    "-C",
    root,
    "-c",
    "user.name=Lervo",
    "-c",
    "user.email=lervo@example.invalid",
    "commit",
    "-q",
    "-m",
    "map",
  ]);
  return root;
}

const heading = (path: string) => ({ path, name: null, description: null });

/** Files that all fall in one name group. */
const filesOfOneGroup = (count: number) =>
  Array.from(
    { length: count },
    (_, index) => `data/samples/rec-${String(index).padStart(6, "0")}.json`,
  );

/** The processor time grouping `paths` takes: other processes that hold the machine add none. */
function timeToGroup(paths: readonly string[]): number {
  const started = process.cpuUsage();
  const [area] = knowledgeRuleScopeAreaFiles([heading("data/")], paths, 120_000);
  const { user, system } = process.cpuUsage(started);
  expect(area?.files).toEqual(["samples/rec-*"]);
  return user + system;
}

describe("the map a rule scope derivation reads (rule lifecycle, Deriving scope)", () => {
  // The cause behind 9 owner rules left unsure on 0.88.0: no manifest described its package, so
  // the map showed only directory names and every path for a rule about a mechanism was a guess.
  it("names the files each area holds, tests included, without the documents it lists by title", async () => {
    const root = await repositoryWith({
      "package.json": "{}",
      "apps/cli/package.json": JSON.stringify({ name: "@lervo/cli" }),
      "apps/cli/src/knowledge-git-hooks.ts": "",
      "apps/cli/src/terminal-context-session.ts": "",
      "apps/cli/test/knowledge-git-hooks.test.ts": "",
      "apps/cli/src/bin.spec.ts": "",
      "scripts/release/check.mjs": "",
      "scripts/fixtures/sample.json": "",
      "docs/specifications/hooks.md": "# Hooks\n",
      "docs/decisions/0001-hooks.md": "# ADR-0001\n",
    });
    const { map } = await readKnowledgeRuleScopeRepository(root);
    const area = (path: string) => map.areas.find((candidate) => candidate.path === path);
    expect(area("apps/cli/")).toEqual({
      path: "apps/cli/",
      name: "@lervo/cli",
      description: null,
      files: [
        "package.json",
        "src/knowledge-git-hooks.ts",
        "src/terminal-context-session.ts",
        "src/bin.spec.ts",
        "test/knowledge-git-hooks.test.ts",
      ],
      filesGrouped: false,
    });
    // A file of a package is named under the package, never again under `apps/`.
    expect(area("apps/")?.files).toEqual([]);
    expect(area("scripts/")?.files).toEqual(["release/check.mjs", "fixtures/sample.json"]);
    expect(area("docs/")?.files).toEqual(["decisions/0001-hooks.md"]);
    expect(map.documents).toEqual([{ path: "docs/specifications/hooks.md", title: "Hooks" }]);
  });

  // ADR-0946: scopes left out governed tests the map never showed. Their number must not cost the
  // other files their names, which are what places a mechanism.
  it("groups many tests without grouping the files beside them, each still matching an entry", async () => {
    const name = (index: number) => `topic-${index}-${"x".repeat(100)}.test.ts`;
    const tests = Array.from({ length: 1_200 }, (_, index) => `apps/cli/test/${name(index)}`);
    const root = await repositoryWith({
      "apps/cli/package.json": "{}",
      "apps/cli/src/terminal-one.ts": "",
      "apps/cli/src/terminal-two.ts": "",
      ...Object.fromEntries(tests.map((path) => [path, ""])),
    });
    const { map } = await readKnowledgeRuleScopeRepository(root);
    const area = map.areas.find((candidate) => candidate.path === "apps/cli/");
    expect(area?.files).toEqual([
      "package.json",
      "src/terminal-one.ts",
      "src/terminal-two.ts",
      "test/topic-*",
    ]);
    expect(area?.filesGrouped).toBe(true);
  });

  it("marks an area grouped when only its other files are, and names its tests", async () => {
    const files = Array.from(
      { length: 1_200 },
      (_, index) => `web/src/topic-${index}-${"x".repeat(100)}.ts`,
    );
    const root = await repositoryWith({
      ...Object.fromEntries(files.map((path) => [path, ""])),
      "web/test/topic.test.ts": "",
    });
    const { map } = await readKnowledgeRuleScopeRepository(root);
    expect(map.areas).toEqual([
      { ...heading("web/"), files: ["src/topic-*", "test/topic.test.ts"], filesGrouped: true },
    ]);
  });

  it("names a group once when tests and other files fall in the same one", async () => {
    const long = "x".repeat(100);
    const files = Array.from({ length: 1_200 }, (_, index) => [
      `data/d${index}-${long}/one.ts`,
      `data/d${index}-${long}/one.test.ts`,
    ]).flat();
    const root = await repositoryWith(Object.fromEntries(files.map((path) => [path, ""])));
    const { map } = await readKnowledgeRuleScopeRepository(root);
    expect(map.areas).toEqual([{ ...heading("data/"), files: ["**"], filesGrouped: true }]);
  });

  it("groups names when the lists do not fit, so every file still matches an entry (Orin's review of #1290)", () => {
    // 100 files in 20 name groups of 5, as a large CLI directory holds them.
    const large = Array.from(
      { length: 100 },
      (_, index) => `big/src/topic${Math.floor(index / 5)}-part-${index % 5}.ts`,
    );
    const paths = [...large, "big/src/main.ts", "small/src/one.ts", "small/src/two.ts"];
    const [big, small] = knowledgeRuleScopeAreaFiles(
      [heading("big/"), heading("small/")],
      paths,
      1_000,
    );
    // The small area keeps every name; the large one names its groups.
    expect(small).toMatchObject({ files: ["src/one.ts", "src/two.ts"], filesGrouped: false });
    expect(big?.filesGrouped).toBe(true);
    expect(big?.files).toContain("src/main.ts");
    expect(big?.files).toContain("src/topic7-part-*");
    for (const path of large)
      expect(big?.files.some((entry) => knowledgeGlobMatch(`big/${entry}`, path) !== null)).toBe(
        true,
      );
  });

  it("narrows to directories and then the area, never dropping a file, when groups do not fit", () => {
    const paths = Array.from({ length: 40 }, (_, index) => `a/d${index % 4}/x${index}-y.ts`);
    for (const budget of [60, 10]) {
      const [area] = knowledgeRuleScopeAreaFiles([heading("a/")], paths, budget);
      for (const path of paths)
        expect(area?.files.some((entry) => knowledgeGlobMatch(`a/${entry}`, path) !== null)).toBe(
          true,
        );
    }
    expect(knowledgeRuleScopeAreaFiles([heading("a/")], paths, 60)[0]?.files).toEqual([
      "d0/*",
      "d1/*",
      "d2/*",
      "d3/*",
    ]);
    expect(knowledgeRuleScopeAreaFiles([heading("a/")], paths, 10)[0]?.files).toEqual(["**"]);
  });

  // Bora's review of #1290: a group gathered its members by copying its list for each file, so
  // 60k files in one group took 3.5s, and the resident reads the map again on each head change.
  // A limit in milliseconds failed on busy machines. This asks how the work grows with the files.
  it(
    "groups the files of one directory in time that grows with their number",
    {
      timeout: 60_000,
    },
    () => {
      const growth = 8;
      const few = filesOfOneGroup(5_000);
      const many = filesOfOneGroup(5_000 * growth);
      const ratios = Array.from({ length: 3 }, () => timeToGroup(many) / timeToGroup(few));
      const [, median] = ratios.sort((left, right) => left - right);
      // On a Mac at load 45 to 66, ratios were 3 to 20 here, and 53 to 95 with the copied lists.
      expect(median).toBeLessThan(growth * 4);
    },
  );

  it("lists every file when they fit", () => {
    const [area] = knowledgeRuleScopeAreaFiles(
      [heading("packages/a/")],
      ["packages/a/src/x.ts", "packages/a/package.json"],
      1_000,
    );
    expect(area).toEqual({
      ...heading("packages/a/"),
      files: ["package.json", "src/x.ts"],
      filesGrouped: false,
    });
  });
});

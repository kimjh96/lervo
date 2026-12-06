import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { promisify } from "node:util";

import { afterEach, describe, expect, it } from "vitest";

import {
  knowledgeRuleScopeAreaFiles,
  readKnowledgeRuleScopeRepository,
} from "../src/knowledge-rule-scope-map.js";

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

describe("the map a rule scope derivation reads (rule lifecycle, Deriving scope)", () => {
  // The cause behind 9 owner rules left unsure on 0.88.0: no manifest described its package, so
  // the map showed only directory names and every path for a rule about a mechanism was a guess.
  it("names the files each area holds, without tests or the documents it lists by title", async () => {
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
      files: ["package.json", "src/knowledge-git-hooks.ts", "src/terminal-context-session.ts"],
      filesOmitted: 0,
    });
    // A file of a package is named under the package, never again under `apps/`.
    expect(area("apps/")?.files).toEqual([]);
    expect(area("scripts/")?.files).toEqual(["release/check.mjs"]);
    expect(area("docs/")?.files).toEqual(["decisions/0001-hooks.md"]);
    expect(map.documents).toEqual([{ path: "docs/specifications/hooks.md", title: "Hooks" }]);
  });

  it("shares the budget so a large area never hides a small one, and spreads what it keeps", () => {
    const large = Array.from(
      { length: 100 },
      (_, index) => `big/src/m${String(index).padStart(3, "0")}.ts`,
    );
    const areas = knowledgeRuleScopeAreaFiles(
      [heading("big/"), heading("small/")],
      [...large, "small/src/one.ts", "small/src/two.ts"],
      // A listed file costs its name relative to the area and 3: 14 for a large one, 13 for a small one.
      26 + 14 * 10,
    );
    const [big, small] = areas;
    expect(small?.files).toEqual(["src/one.ts", "src/two.ts"]);
    expect(big?.files).toHaveLength(10);
    expect(big?.filesOmitted).toBe(90);
    // Kept files come from the whole path order, not only its start.
    expect(big?.files[0]).toBe("src/m000.ts");
    expect(big?.files.at(-1)).toBe("src/m090.ts");
  });

  it("lists every file when they fit", () => {
    const [area] = knowledgeRuleScopeAreaFiles(
      [heading("packages/a/")],
      ["packages/a/src/x.ts", "packages/a/package.json"],
      1_000,
    );
    expect(area).toEqual({
      ...heading("packages/a/"),
      files: ["package.json", "src/x.ts"],
      filesOmitted: 0,
    });
  });
});

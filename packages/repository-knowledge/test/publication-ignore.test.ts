import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, expect, it } from "vitest";

import {
  applyRepositoryLayoutMigrationPlan,
  createRepositoryLayoutMigrationPlan,
  defaultRepositoryKnowledgePolicy,
  scanRepositoryKnowledge,
} from "../src/index.js";
import { lintPublicationRootResidents } from "../src/publication-root-lint.js";
import type { KnowledgeLintIssue } from "../src/types.js";

const IGNORE_FILE = "docs/knowledge/.gitignore";
const OWNER_RULES = "node_modules/\ndist/\n";
const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

function git(root: string, ...args: string[]): string {
  return execFileSync(
    "git",
    ["-C", root, "-c", "user.name=Test", "-c", "user.email=test@lervo.invalid", ...args],
    { encoding: "utf8" },
  );
}

/** A repository whose own `.gitignore` was there before Lervo, as `ownRules`. */
async function repository(
  ownRules: string,
  files: Record<string, string> = {},
  workTree = true,
): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-publication-ignore-"));
  roots.push(root);
  const all = { ".gitignore": ownRules, "README.md": "# Example\n", ...files };
  for (const [path, content] of Object.entries(all)) {
    await mkdir(dirname(resolve(root, path)), { recursive: true });
    await writeFile(resolve(root, path), content);
  }
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_publication_ignore" }));
  if (workTree) {
    git(root, "init", "-q", "-b", "main");
    git(root, "add", "-A");
    git(root, "commit", "-q", "-m", "fixture");
  }
  return root;
}

const plan = (root: string) => createRepositoryLayoutMigrationPlan({ repositoryRoot: root });
const snapshotId = async (root: string) =>
  (
    await scanRepositoryKnowledge({
      repositoryRoot: root,
      projectId: "prj_publication_ignore",
      policy: defaultRepositoryKnowledgePolicy,
    })
  ).snapshotId;
const plannedPaths = async (root: string) =>
  (await plan(root)).operations.map((operation) => operation.path);

it("puts the rule in Lervo's own folder and leaves the owner's .gitignore alone", async () => {
  const root = await repository(OWNER_RULES);
  const snapshot = await snapshotId(root);

  const first = await plan(root);
  expect(first).toMatchObject({ status: "ready", moves: [], userUpdates: [] });
  expect(first.operations.filter((operation) => operation.path.endsWith(".gitignore"))).toEqual([
    expect.objectContaining({ path: IGNORE_FILE, action: "create", ownership: "lervo_generated" }),
  ]);
  await applyRepositoryLayoutMigrationPlan({
    plan: first,
    itemBindings: [],
    now: new Date(),
    recordApplied: () => undefined,
  });

  expect(await readFile(resolve(root, ".gitignore"), "utf8")).toBe(OWNER_RULES);
  await writeFile(resolve(root, "docs/knowledge/index.md"), "# Index\n");
  await mkdir(resolve(root, "docs/knowledge/repository"));
  await writeFile(resolve(root, "docs/knowledge/repository/a.md"), "# A\n");
  expect(git(root, "status", "--porcelain", "-uall", "--", "docs/knowledge").trim()).toBe(
    `?? ${IGNORE_FILE}`,
  );
  expect((await plan(root)).status).toBe("current");
  expect(await snapshotId(root)).toBe(snapshot);

  const issues: KnowledgeLintIssue[] = [];
  await lintPublicationRootResidents({
    root,
    publicationRoot: "docs/knowledge",
    generatedPaths: new Set(["docs/knowledge/index.md", "docs/knowledge/repository/a.md"]),
    issues,
  });
  expect(issues).toEqual([]);
});

it("plans the rule beside an index page that an earlier version committed", async () => {
  const root = await repository(OWNER_RULES, { "docs/knowledge/index.md": "# Index\n" });
  expect(await plannedPaths(root)).toContain(IGNORE_FILE);
});

it.each([
  ["the block an earlier version wrote", "# lervo:begin x\ndocs/knowledge/\n# lervo:end x\n"],
  ["a wider rule of the owner's", "docs/\n"],
])("adds nothing when %s already covers the pages", async (_name, rules) => {
  const root = await repository(rules);
  git(root, "add", "-f", ".");
  expect(await plannedPaths(root)).not.toContain(IGNORE_FILE);
});

it("reads the rule itself, not the tracked index page it covers", async () => {
  const root = await repository("");
  await mkdir(resolve(root, "docs/knowledge"), { recursive: true });
  await writeFile(resolve(root, "docs/knowledge/index.md"), "# Index\n");
  git(root, "add", "-A");
  await writeFile(resolve(root, ".gitignore"), "docs/knowledge/\n");
  expect(await plannedPaths(root)).not.toContain(IGNORE_FILE);
});

it("keeps an ignore file that is already in the folder", async () => {
  const root = await repository(OWNER_RULES, { [IGNORE_FILE]: "drafts/\n" });
  expect(await plannedPaths(root)).not.toContain(IGNORE_FILE);
});

it("adds nothing outside a Git work tree", async () => {
  const root = await repository(OWNER_RULES, {}, false);
  expect(await plannedPaths(root)).not.toContain(IGNORE_FILE);
});

import { execFileSync } from "node:child_process";
import { lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, expect, it } from "vitest";

import {
  applyKnowledgeMigrationPlan,
  createKnowledgeMigrationPlan,
  createRepositoryLayoutMigrationPlan,
  defaultRepositoryKnowledgePolicy,
  lintRepositoryKnowledge,
  personHeldPublicationPages,
  showPersonHeldPublicationPages,
} from "../src/index.js";
import { publicationIgnoreHeader } from "../src/structural-publication-ownership.js";
import { structuralManifestPath } from "../src/structural-projection.js";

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

async function put(root: string, path: string, content: string): Promise<void> {
  await mkdir(dirname(resolve(root, path)), { recursive: true });
  await writeFile(resolve(root, path), content);
}

/** A committed repository whose own `.gitignore` was there before Lervo. */
async function repository(
  input: { publicationRoot?: string; files?: Record<string, string> } = {},
): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-publication-ignore-"));
  roots.push(root);
  const files = { ".gitignore": OWNER_RULES, "README.md": "# Example\n", ...input.files };
  for (const [path, content] of Object.entries(files)) await put(root, path, content);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_publication_ignore" }));
  if (input.publicationRoot !== undefined)
    await put(
      root,
      ".lervo/knowledge/policy.yaml",
      JSON.stringify({
        ...defaultRepositoryKnowledgePolicy,
        publicationRoot: input.publicationRoot,
      }),
    );
  git(root, "init", "-q", "-b", "main");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "fixture");
  return root;
}

const plan = (root: string) => createKnowledgeMigrationPlan({ repositoryRoot: root });
const publish = async (root: string) =>
  applyKnowledgeMigrationPlan(await plan(root), new Date(), () => undefined);
const ignoreOperation = async (root: string, path = IGNORE_FILE) =>
  (await plan(root)).operations.find((operation) => operation.path === path);
const visible = (root: string, folder: string) =>
  git(root, "status", "--porcelain", "-uall", "--", folder)
    .split("\n")
    .filter((line) => line.length > 0);

it.each(["docs/knowledge", "generated/kb", "docs", "./docs/knowledge/"])(
  "hides the pages of %s and itself, and nothing a person puts there",
  async (publicationRoot) => {
    const root = await repository({ publicationRoot });
    await publish(root);
    expect(visible(root, publicationRoot)).toEqual([]);

    await put(root, `${publicationRoot}/owner-note.md`, "# Mine\n");
    await put(root, `${publicationRoot}/owner/index.md`, "# Mine too\n");
    expect(visible(root, publicationRoot)).toHaveLength(2);
    expect(await readFile(resolve(root, ".gitignore"), "utf8")).toBe(OWNER_RULES);
  },
);

it("plans no change to the owner's .gitignore, and settles", async () => {
  const root = await repository();
  const layout = await createRepositoryLayoutMigrationPlan({ repositoryRoot: root });
  expect(layout.userUpdates).toEqual([]);
  expect(layout.operations.filter(({ path }) => path.endsWith(".gitignore"))).toEqual([]);

  await publish(root);
  const settled = await plan(root);
  expect(settled.operations.filter(({ action }) => action !== "unchanged")).toEqual([]);
  expect((await lintRepositoryKnowledge(root)).issues.map(({ path }) => path)).not.toContain(
    IGNORE_FILE,
  );
});

it("keeps a page Git already tracks tracked", async () => {
  const root = await repository();
  await publish(root);
  git(root, "add", "-f", "docs/knowledge/index.md");
  git(root, "commit", "-q", "-m", "track the index");
  await put(root, "docs/knowledge/index.md", "changed\n");
  expect(visible(root, "docs/knowledge")).toEqual([" M docs/knowledge/index.md"]);
});

it("replaces a file of its own that no recorded generation wrote", async () => {
  const root = await repository();
  await put(root, IGNORE_FILE, `${publicationIgnoreHeader}\n/.gitignore\n`);
  expect(await ignoreOperation(root)).toMatchObject({ action: "update" });
  await publish(root);
  expect(visible(root, "docs/knowledge")).toEqual([]);
});

it("leaves an ignore file of the owner's in the folder as it is", async () => {
  const root = await repository({ files: { [IGNORE_FILE]: "drafts/\n" } });
  expect(await ignoreOperation(root)).toBeUndefined();
  await publish(root);
  expect(await readFile(resolve(root, IGNORE_FILE), "utf8")).toBe("drafts/\n");
});

it("leaves the file alone once the owner takes it over after a generation", async () => {
  const root = await repository();
  await publish(root);
  await put(root, IGNORE_FILE, "drafts/\n");
  const next = await plan(root);
  expect(next.status).toBe("ready");
  await applyKnowledgeMigrationPlan(next, new Date(), () => undefined);
  expect(await readFile(resolve(root, IGNORE_FILE), "utf8")).toBe("drafts/\n");
});

it("never writes through a link", async () => {
  const root = await repository();
  await mkdir(resolve(root, "docs/knowledge"), { recursive: true });
  await symlink("../../.gitignore", resolve(root, IGNORE_FILE));
  expect(await ignoreOperation(root)).toBeUndefined();
  expect((await lstat(resolve(root, IGNORE_FILE))).isSymbolicLink()).toBe(true);
});

it("writes none when the pages are at the repository root", async () => {
  const root = await repository({ publicationRoot: "." });
  expect((await plan(root)).operations.filter(({ path }) => path.endsWith(".gitignore"))).toEqual(
    [],
  );
});

it("takes over the pages recorded under another spelling of the same folder", async () => {
  const root = await repository({ publicationRoot: "./docs/knowledge/" });
  await publish(root);
  const manifestPath = resolve(root, structuralManifestPath);
  const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as {
    outputs: { path: string; contentHash: string }[];
  };
  expect(manifest.outputs.some(({ path }) => path === "docs/knowledge/index.md")).toBe(true);
  // As a build before ADR-0927 recorded them.
  for (const output of manifest.outputs)
    if (output.path.startsWith("docs/")) output.path = `./${output.path}`;
  await writeFile(manifestPath, JSON.stringify(manifest));

  const next = await plan(root);
  expect(next.status).toBe("ready");
  expect(
    next.operations.filter(({ path, action }) => path.includes("docs/") && action !== "unchanged"),
  ).toEqual([]);
});

const PAGE = "docs/knowledge/index.md";
const OWNER_PAGE = "# My own index\n";

it("shows Git a page a person replaced, though it blocks the plan", async () => {
  const root = await repository();
  git(root, "switch", "-q", "-c", "other");
  await put(root, PAGE, "# Other branch\n");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "track the page");
  git(root, "switch", "-q", "main");
  await publish(root);
  await put(root, PAGE, OWNER_PAGE);
  expect((await plan(root)).status).toBe("blocked");
  expect(visible(root, "docs/knowledge")).toEqual([]);

  expect(await showPersonHeldPublicationPages(root)).toEqual(["/index.md"]);
  expect(visible(root, "docs/knowledge")).toEqual([`?? ${PAGE}`]);
  expect(() => git(root, "switch", "-q", "other")).toThrow();
  expect(await readFile(resolve(root, PAGE), "utf8")).toBe(OWNER_PAGE);
  // The next generation lists what the check left, so the two never undo each other.
  expect(await ignoreOperation(root)).toMatchObject({ action: "unchanged" });
  expect(await showPersonHeldPublicationPages(root)).toEqual([]);

  await rm(resolve(root, PAGE));
  await publish(root);
  expect(visible(root, "docs/knowledge")).toEqual([]);
});

it("shows a page a person replaced with a link", async () => {
  const root = await repository();
  await publish(root);
  await rm(resolve(root, PAGE));
  await symlink("../../README.md", resolve(root, PAGE));
  expect(await showPersonHeldPublicationPages(root)).toEqual(["/index.md"]);
  expect(visible(root, "docs/knowledge")).toEqual([`?? ${PAGE}`]);
});

it("keeps the list for pages that are Lervo's or missing, and for a person's ignore file", async () => {
  const root = await repository();
  expect(await showPersonHeldPublicationPages(root)).toEqual([]);
  await publish(root);
  await rm(resolve(root, PAGE));
  expect(await showPersonHeldPublicationPages(root)).toEqual([]);

  await put(root, PAGE, OWNER_PAGE);
  await put(root, IGNORE_FILE, "/index.md\n");
  expect(await showPersonHeldPublicationPages(root)).toEqual([]);
  expect(await readFile(resolve(root, IGNORE_FILE), "utf8")).toBe("/index.md\n");
});

it("leaves the list to the next check while a materialization holds it", async () => {
  const root = await repository();
  await publish(root);
  await put(root, PAGE, OWNER_PAGE);
  const marker = resolve(root, ".lervo/state/knowledge/materialization-transaction");
  await mkdir(marker, { recursive: true });
  await writeFile(resolve(marker, "journal.json"), "{}");
  expect(await showPersonHeldPublicationPages(root)).toEqual([]);
  expect(await personHeldPublicationPages(root)).toEqual(["/index.md"]);

  await rm(marker, { recursive: true });
  expect(await showPersonHeldPublicationPages(root)).toEqual(["/index.md"]);
});

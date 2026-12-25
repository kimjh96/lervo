import { mkdir, mkdtemp, open, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, beforeEach, expect, it } from "vitest";

import { createGuardedFileSwap } from "../src/guarded-file-swap.js";
import { sha256 } from "../src/integrity.js";

const OLD = "old page\n";
const NEW = "new page\n";
const SAVED = "a person's text\n";

let root: string;
let page: string;
let aside: string;

beforeEach(async () => {
  root = await mkdtemp(resolve(tmpdir(), "lervo-guarded-swap-"));
  page = resolve(root, "page.md");
  aside = resolve(root, "aside");
  await mkdir(resolve(root, "new"));
});
afterEach(() => rm(root, { recursive: true, force: true }));

const at = (path: string) => readFile(path, "utf8");

/** Saves as most editors do: a new file takes the page's place. */
async function saveAsNewFile(content: string): Promise<void> {
  await writeFile(`${page}.tmp`, content);
  await rename(`${page}.tmp`, page);
}

async function replacement(expected: string | null) {
  const staged = resolve(root, "new/page.md");
  await writeFile(staged, NEW);
  return {
    path: "page.md",
    target: page,
    expectedHash: expected === null ? null : sha256(expected),
    next: { staged, hash: sha256(NEW) },
  };
}

it("replaces a page, and undo brings the old one back", async () => {
  await writeFile(page, OLD);
  const files = createGuardedFileSwap(aside);
  await files.swap(await replacement(OLD));
  expect(await at(page)).toBe(NEW);
  await files.undo();
  expect(await at(page)).toBe(OLD);
  expect(await files.discardTaken()).toEqual([]);
  expect(await at(page)).toBe(OLD);
  expect(await readdir(aside)).toEqual([]);
});

it("does not take out a page that was saved after the plan", async () => {
  await writeFile(page, SAVED);
  const files = createGuardedFileSwap(aside);
  await expect(files.swap(await replacement(OLD))).rejects.toMatchObject({
    code: "knowledge_plan_stale",
  });
  await files.undo();
  expect(await files.discardTaken()).toEqual([]);
  expect(await at(page)).toBe(SAVED);
});

it("does not write over a page someone made where none was planned", async () => {
  await writeFile(page, SAVED);
  const files = createGuardedFileSwap(aside);
  await expect(files.swap(await replacement(null))).rejects.toMatchObject({
    code: "knowledge_plan_stale",
  });
  await files.undo();
  expect(await files.discardTaken()).toEqual([]);
  expect(await at(page)).toBe(SAVED);
});

it("stops before the record when an open editor wrote to the replaced page", async () => {
  await writeFile(page, OLD);
  const editor = await open(page, "r+");
  const files = createGuardedFileSwap(aside);
  await files.swap(await replacement(OLD));
  await editor.writeFile(SAVED);
  await editor.close();
  await expect(files.assertTakenUnchanged()).rejects.toMatchObject({
    code: "knowledge_plan_stale",
  });
  await files.undo();
  expect(await files.discardTaken()).toEqual([]);
  expect(await at(page)).toBe(SAVED);
});

it("keeps what an open editor writes to the new page after undo took it out", async () => {
  await writeFile(page, OLD);
  const files = createGuardedFileSwap(aside);
  await files.swap(await replacement(OLD));
  const editor = await open(page, "r+");
  await files.undo();
  await editor.writeFile(SAVED);
  await editor.close();
  expect(await files.discardTaken()).toEqual([]);
  expect(await at(page)).toBe(SAVED);
});

it("keeps both of two saves, and says where the older one is", async () => {
  await writeFile(page, OLD);
  const editor = await open(page, "r+");
  const files = createGuardedFileSwap(aside);
  await files.swap(await replacement(OLD));
  await editor.writeFile(SAVED);
  await editor.close();
  await saveAsNewFile("a second save\n");
  const kept = await files.discardTaken();
  expect(await at(page)).toBe("a second save\n");
  expect(kept.map(({ path }) => path)).toEqual(["page.md"]);
  expect(await at(kept[0]!.keptAt)).toBe(SAVED);
});

it("keeps a save to a page it deleted", async () => {
  await writeFile(page, OLD);
  const editor = await open(page, "r+");
  const files = createGuardedFileSwap(aside);
  await files.swap({ path: "page.md", target: page, expectedHash: sha256(OLD), next: null });
  await editor.writeFile(SAVED);
  await editor.close();
  expect(await files.discardTaken()).toEqual([]);
  expect(await at(page)).toBe(SAVED);
});

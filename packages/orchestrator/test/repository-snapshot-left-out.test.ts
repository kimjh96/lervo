import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { afterEach, expect, it } from "vitest";

import { captureRepositorySnapshot } from "../src/index.js";
import { createCachedRepositorySnapshotCapture } from "../src/repository-snapshot-cache.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function repository(files: readonly string[]): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-snapshot-left-out-"));
  roots.push(root);
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: root });
  for (const path of files) await put(root, path, "text\n");
  return root;
}

async function put(root: string, path: string, text: string): Promise<void> {
  await mkdir(dirname(resolve(root, path)), { recursive: true });
  await writeFile(resolve(root, path), text);
}

it("names what its policy left out, in one order, and none of it is in the revision", async () => {
  const root = await repository(["a.txt", "vendor/b.txt", "docs/.vercel/c.md", ".lervo/state/d"]);
  const { files, leftOut } = await captureRepositorySnapshot(root);
  expect(Object.keys(files)).toEqual(["a.txt"]);
  expect(leftOut).toEqual({
    paths: [".git", ".lervo/state", "docs/.vercel", "vendor"],
    ignored: [],
  });
});

it("does not name what Git ignores, also when Git began to ignore it since", async () => {
  const root = await repository([
    "a.txt",
    "vendor/b.txt",
    "docs/.vercel/c.md",
    ".lervo/state/d",
    ".lervo/e",
  ]);
  const capture = createCachedRepositorySnapshotCapture();
  expect(await capture(root)).toMatchObject({
    leftOut: { paths: [".git", ".lervo/state", "docs/.vercel", "vendor"] },
  });
  await put(root, ".gitignore", "vendor/\n.lervo/state/\n");
  expect(await capture(root)).toMatchObject({ leftOut: { paths: [".git", "docs/.vercel"] } });
  await put(root, ".gitignore", "docs/\n.lervo/state/\n");
  expect(await capture(root)).toMatchObject({ leftOut: { paths: [".git", "vendor"] } });
});

it("names what Git ignores inside what its policy left out", async () => {
  const root = await repository(["a.txt", "vendor/b.txt", "vendor/out/c.txt", "vendor/d.log"]);
  await put(root, ".gitignore", "out/\n*.log\n");
  await put(root, "e.log", "not inside\n");
  const { leftOut } = await captureRepositorySnapshot(root);
  expect(leftOut).toEqual({
    paths: [".git", "vendor"],
    ignored: ["vendor/d.log", "vendor/out/"],
  });
  execFileSync("git", ["add", "-f", "vendor/d.log"], { cwd: root });
  expect((await captureRepositorySnapshot(root)).leftOut.ignored).toEqual(["vendor/out/"]);
});

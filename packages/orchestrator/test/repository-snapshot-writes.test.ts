import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, expect, it } from "vitest";

import { captureRepositorySnapshot, sameRepositoryWrites } from "../src/index.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function repository(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-snapshot-writes-"));
  roots.push(root);
  await writeFile(resolve(root, "a.txt"), "alpha\n");
  await writeFile(resolve(root, "b.txt"), "beta\n");
  return root;
}

it("agrees on a checkout that nobody wrote, state of Lervo's own aside", async () => {
  const root = await repository();
  const before = await captureRepositorySnapshot(root);
  await mkdir(resolve(root, ".lervo/state"), { recursive: true });
  await writeFile(resolve(root, ".lervo/state/x.json"), "{}\n");
  expect(sameRepositoryWrites(before, await captureRepositorySnapshot(root))).toBe(true);
});

it.each<[string, (root: string) => Promise<void>]>([
  [
    "was written and put back",
    async (root) => {
      await writeFile(resolve(root, "a.txt"), "other\n");
      await writeFile(resolve(root, "a.txt"), "alpha\n");
    },
  ],
  [
    "was replaced by a copy with the same bytes",
    async (root) => {
      await writeFile(resolve(root, "c.txt"), "alpha\n");
      await rename(resolve(root, "c.txt"), resolve(root, "a.txt"));
    },
  ],
])("tells a file that %s, though the revision is the same", async (_name, write) => {
  const root = await repository();
  const before = await captureRepositorySnapshot(root);
  await write(root);
  const after = await captureRepositorySnapshot(root);
  expect(after.revision).toBe(before.revision);
  expect(sameRepositoryWrites(before, after)).toBe(false);
});

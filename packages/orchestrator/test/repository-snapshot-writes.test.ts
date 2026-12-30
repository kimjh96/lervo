import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, expect, it } from "vitest";

import { captureRepositorySnapshot, sameRepositoryMoment } from "../src/index.js";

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
  expect(sameRepositoryMoment(before, await captureRepositorySnapshot(root))).toBe(true);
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
  expect(sameRepositoryMoment(before, after)).toBe(false);
});

it("tells a HEAD that names another commit over the same bytes", async () => {
  const root = await repository();
  const identity = ["-c", "user.name=Developer", "-c", "user.email=author@example.com"];
  const git = (...args: string[]) => execFileSync("git", [...identity, ...args], { cwd: root });
  git("init", "-q", "-b", "main");
  git("add", "-A");
  git("commit", "-qm", "docs: start");
  const before = await captureRepositorySnapshot(root);
  expect(sameRepositoryMoment(before, await captureRepositorySnapshot(root))).toBe(true);
  git("commit", "-qm", "docs: nothing", "--allow-empty");
  const after = await captureRepositorySnapshot(root);
  expect([after.revision, after.writes]).toEqual([before.revision, before.writes]);
  expect(sameRepositoryMoment(before, after)).toBe(false);
});

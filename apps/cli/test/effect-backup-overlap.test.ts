import { randomBytes } from "node:crypto";
import { chmod, copyFile, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { resolveProjectPaths } from "@lervo/project";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

/** Runs once at the named step, so a test can place another command exactly there. */
const at = vi.hoisted(() => ({
  beforeManifest: null as (() => Promise<void>) | null,
  afterManifest: null as (() => Promise<void>) | null,
  beforePreimage: null as (() => Promise<void>) | null,
}));

async function reach(step: keyof typeof at): Promise<void> {
  const run = at[step];
  at[step] = null;
  await run?.();
}

vi.mock("../src/effect-backup-manifest.js", async (original) => {
  const actual = await original<typeof import("../src/effect-backup-manifest.js")>();
  return {
    ...actual,
    writeManifest: async (...input: Parameters<typeof actual.writeManifest>) => {
      await reach("beforeManifest");
      await actual.writeManifest(...input);
      await reach("afterManifest");
    },
    readPreimage: async (...input: Parameters<typeof actual.readPreimage>) => {
      await reach("beforePreimage");
      return actual.readPreimage(...input);
    },
  };
});

const {
  compactEffectBackups,
  releaseEffectBackup,
  restoreEffectBackup,
  sealEffectBackup,
  takeEffectBackup,
} = await import("../src/effect-backup.js");
const { workingTreeEffectLine } = await import("../src/working-tree-effect.js");

const body = randomBytes(100_000).toString("hex");
const generation = (index: number): string => `${body}\ngeneration ${index}\n`;

let root: string;
beforeEach(async () => {
  root = await mkdtemp(resolve(tmpdir(), "lervo-effect-backup-overlap-"));
});
afterEach(async () => {
  Object.assign(at, { beforeManifest: null, afterManifest: null, beforePreimage: null });
  await rm(root, { recursive: true, force: true });
});

const path = (name: string): string => resolve(root, name);
const read = (name: string): Promise<string> => readFile(path(name), "utf8");
const stored = (id: string, name = ""): string =>
  resolve(resolveProjectPaths(root).data, "backups", id, name);
const copies = async (id: string): Promise<string[]> =>
  (await readdir(stored(id))).filter((name) => name !== "manifest.json").sort();

/** One sealed effect that took each file from generation 0 to 1, with whole copies. */
async function sealed(...names: string[]): Promise<string> {
  for (const name of names) await writeFile(path(name), generation(0));
  const backup = await takeEffectBackup({
    repositoryRoot: root,
    effect: "working_tree_effect",
    reason: "fixture",
    files: names.map(path),
  });
  for (const name of names) await writeFile(path(name), generation(1));
  await sealEffectBackup(root, backup);
  return backup.backupId;
}

it("removes the whole copy a pass left when it stopped after the manifest", async () => {
  const id = await sealed("a");
  await copyFile(stored(id, "file-0"), path("kept"));
  expect(await compactEffectBackups(root)).toEqual([]);
  await copyFile(path("kept"), stored(id, "file-0"));
  await writeFile(stored(id, "file-0.delta.next"), "unfinished");
  expect(await compactEffectBackups(root)).toEqual([]);
  expect(await copies(id)).toEqual(["file-0.delta"]);
  await restoreEffectBackup({ repositoryRoot: root, backupId: id });
  expect(await read("a")).toBe(generation(0));
});

it.skipIf(process.getuid?.() === 0)(
  "reports a whole copy it could not remove, and the next pass removes it",
  async () => {
    const id = await sealed("a");
    at.afterManifest = () => chmod(stored(id), 0o500);
    try {
      expect(await compactEffectBackups(root)).toEqual([{ backupId: id, code: "EACCES" }]);
      expect(await copies(id)).toEqual(["file-0", "file-0.delta"]);
      expect(await compactEffectBackups(root)).toEqual([{ backupId: id, code: "EACCES" }]);
    } finally {
      await chmod(stored(id), 0o700);
    }
    expect(await compactEffectBackups(root)).toEqual([]);
    expect(await copies(id)).toEqual(["file-0.delta"]);
  },
);

it("keeps the undo when a second pass starts before the first writes its manifest", async () => {
  const id = await sealed("a", "b");
  // The first pass finds "a" rewritten, so it shrinks only "b"; the second would shrink both.
  await writeFile(path("a"), "a later effect");
  let second: unknown;
  at.beforeManifest = async () => {
    await writeFile(path("a"), generation(1));
    second = await compactEffectBackups(root);
  };
  expect(await compactEffectBackups(root)).toEqual([]);
  const busy = [{ backupId: null, code: "backup_compaction_busy" }];
  expect(second).toEqual(busy);
  expect(
    workingTreeEffectLine(
      {
        status: "working_tree",
        changedPaths: ["a"],
        backupId: id,
        keptUntil: "2026-12-31",
        uncompactedBackups: busy,
      },
      null,
    ),
  ).toContain("could not shrink the older backups (backup_compaction_busy)");
  expect(await copies(id)).toEqual(["file-0", "file-1.delta"]);
  expect(await compactEffectBackups(root)).toEqual([]);
  expect(await copies(id)).toEqual(["file-0.delta", "file-1.delta"]);
  await restoreEffectBackup({ repositoryRoot: root, backupId: id });
  expect([await read("a"), await read("b")]).toEqual([generation(0), generation(0)]);
});

it("restores a backup that a pass shrinks while its copies are read", async () => {
  const id = await sealed("a", "b");
  at.beforePreimage = async () => {
    expect(await compactEffectBackups(root)).toEqual([]);
  };
  await restoreEffectBackup({ repositoryRoot: root, backupId: id });
  expect([await read("a"), await read("b")]).toEqual([generation(0), generation(0)]);
});

it("reports no failure for a backup another command releases during the pass", async () => {
  const ids = [await sealed("a"), await sealed("b")];
  // The pass has listed both; it is writing one and has not opened the other.
  at.beforeManifest = async () => {
    for (const id of ids) expect(await releaseEffectBackup(root, id)).toBe(true);
  };
  expect(await compactEffectBackups(root)).toEqual([]);
});

it("still reports a backup that is in place and lost its copy", async () => {
  const id = await sealed("a");
  await rm(stored(id, "file-0"));
  expect(await compactEffectBackups(root)).toEqual([{ backupId: id, code: "ENOENT" }]);
});

import { randomBytes } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { resolveProjectPaths } from "@lervo/project";
import { sha256 } from "@lervo/repository-knowledge";
import { afterEach, beforeEach, expect, it } from "vitest";

import {
  compactEffectBackups,
  restoreEffectBackup,
  sealEffectBackup,
  takeEffectBackup,
  type EffectBackup,
} from "../src/effect-backup.js";
import { applyWorkingTreeEffect, workingTreeEffectLine } from "../src/working-tree-effect.js";

const DERIVED = ".lervo/state/knowledge/current/inventory.json";
const POINTER = ".lervo/state/knowledge/structural/manifests/current.json";
const SIZE = 200_000;
/** Content that does not compress, so only a difference can be small. */
const body = randomBytes(SIZE / 2).toString("hex");
const generation = (index: number): string => `${body}\ngeneration ${index}\n`;

let root: string;
beforeEach(async () => {
  root = await mkdtemp(resolve(tmpdir(), "lervo-effect-backup-compaction-"));
  await write({ [DERIVED]: generation(0), "page.md": "page 0" });
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function write(contents: Record<string, string>): Promise<void> {
  for (const [path, content] of Object.entries(contents)) {
    await mkdir(dirname(resolve(root, path)), { recursive: true });
    await writeFile(resolve(root, path), content);
  }
}

const read = (path: string): Promise<string> => readFile(resolve(root, path), "utf8");
const backupPath = (id: string, name = ""): string =>
  resolve(resolveProjectPaths(root).data, "backups", id, name);
const restore = (backupId: string) => restoreEffectBackup({ repositoryRoot: root, backupId });

function take(at: number, paths: string[]): Promise<EffectBackup> {
  return takeEffectBackup({
    repositoryRoot: root,
    effect: "working_tree_effect",
    reason: `effect ${at}`,
    files: paths.map((path) => resolve(root, path)),
    now: new Date(Date.parse("2026-12-01T00:00:00Z") + at * 1_000),
  });
}

/** A sealed effect as an earlier Lervo left it, with whole copies. */
async function sealed(at: number, contents: Record<string, string>): Promise<string> {
  const backup = await take(at, Object.keys(contents));
  await write(contents);
  await sealEffectBackup(root, backup);
  return backup.backupId;
}

async function effect(at: number, contents: Record<string, string>): Promise<string> {
  const id = await sealed(at, contents);
  expect(await compactEffectBackups(root)).toEqual([]);
  return id;
}

async function storedNames(id: string): Promise<string[]> {
  return (await readdir(backupPath(id))).filter((name) => name !== "manifest.json").sort();
}

async function storedBytes(): Promise<number> {
  let sum = 0;
  for (const id of await readdir(backupPath("")))
    for (const name of await storedNames(id)) sum += (await stat(backupPath(id, name))).size;
  return sum;
}

it("stays small however often the same file is refreshed, and undoes every refresh in turn", async () => {
  const ids: string[] = [];
  for (let index = 1; index <= 20; index += 1)
    ids.push(await effect(index, { [DERIVED]: generation(index), "page.md": `page ${index}` }));
  expect(await storedBytes()).toBeLessThan(SIZE / 20);
  for (let index = 20; index >= 1; index -= 1) {
    expect(await restore(ids[index - 1]!)).toMatchObject({ restoredPaths: 2 });
    expect(await read(DERIVED)).toBe(generation(index - 1));
    expect(await read("page.md")).toBe(`page ${index - 1}`);
  }
});

it("undoes an effect that created or removed a large file", async () => {
  const created = await effect(1, { "new.json": generation(1) });
  const removal = await take(2, [DERIVED]);
  await rm(resolve(root, DERIVED));
  await sealEffectBackup(root, removal);
  expect(await compactEffectBackups(root)).toEqual([]);
  expect(await storedNames(removal.backupId)).toEqual(["file-0.delta"]);
  await restore(removal.backupId);
  await restore(created);
  expect(await read(DERIVED)).toBe(generation(0));
  await expect(stat(resolve(root, "new.json"))).rejects.toMatchObject({ code: "ENOENT" });
});

it("keeps the last writer's undo when two effects overlap", async () => {
  const first = await take(1, [DERIVED]);
  const second = await take(2, [DERIVED]);
  await write({ [DERIVED]: generation(2) });
  await sealEffectBackup(root, second);
  expect(await compactEffectBackups(root)).toEqual([]);
  await write({ [DERIVED]: generation(1) });
  await sealEffectBackup(root, first);
  expect(await compactEffectBackups(root)).toEqual([]);
  await expect(restore(second.backupId)).rejects.toMatchObject({ code: "restore_conflict" });
  await restore(first.backupId);
  expect(await read(DERIVED)).toBe(generation(0));
});

it("refuses an undo as a whole when one path was rewritten since", async () => {
  await write({ [POINTER]: "generation 0" });
  const earlier = await effect(1, { [DERIVED]: generation(1), [POINTER]: "generation 1" });
  await effect(2, { [POINTER]: "generation 2" });
  await expect(restore(earlier)).rejects.toMatchObject({ code: "restore_conflict" });
  expect(await read(DERIVED)).toBe(generation(1));
  expect(await read(POINTER)).toBe("generation 2");
});

it("shrinks a backlog of whole copies eight backups at a time, oldest first", async () => {
  const ids: string[] = [];
  for (let index = 1; index <= 10; index += 1)
    ids.push(await sealed(index, { [DERIVED]: generation(index) }));
  expect(await compactEffectBackups(root)).toEqual([]);
  expect(await Promise.all(ids.map(storedNames))).toEqual([
    ...Array.from({ length: 8 }, () => ["file-0.delta"]),
    ["file-0"],
    ["file-0"],
  ]);
  expect(await compactEffectBackups(root)).toEqual([]);
  expect(await storedBytes()).toBeLessThan(SIZE / 20);
  for (const id of ids.reverse()) await restore(id);
  expect(await read(DERIVED)).toBe(generation(0));
});

it("keeps the whole copy when what the effect wrote is gone, and when the copy is small", async () => {
  const id = await sealed(1, { [DERIVED]: generation(1), "page.md": "page 1" });
  await write({ [DERIVED]: "edited by hand" });
  expect(await compactEffectBackups(root)).toEqual([]);
  expect(await storedNames(id)).toEqual(["file-0", "file-1"]);
  await write({ [DERIVED]: generation(1) });
  expect(await compactEffectBackups(root)).toEqual([]);
  expect(await storedNames(id)).toEqual(["file-0.delta", "file-1"]);
});

it("leaves the copy of an effect that is still running", async () => {
  const running = await take(1, [DERIVED]);
  await effect(2, { [DERIVED]: generation(2) });
  expect(await storedNames(running.backupId)).toEqual(["file-0"]);
  await restore(running.backupId);
  expect(await read(DERIVED)).toBe(generation(0));
});

it("marks a backup with a difference so that an earlier Lervo refuses it", async () => {
  const version = async (id: string): Promise<unknown> =>
    (JSON.parse(await readFile(backupPath(id, "manifest.json"), "utf8")) as Record<string, unknown>)
      .schemaVersion;
  expect(await version(await effect(1, { "page.md": "page 1" }))).toBe(1);
  expect(await version(await effect(2, { [DERIVED]: generation(2) }))).toBe(2);
});

it("changes nothing when a stored difference is damaged or missing", async () => {
  const id = await effect(1, { "page.md": "page 1", [DERIVED]: generation(1) });
  const delta = backupPath(id, "file-1.delta");
  for (const damage of [() => writeFile(delta, "damaged"), () => rm(delta)]) {
    await damage();
    await expect(restore(id)).rejects.toMatchObject({ code: "backup_damaged" });
    expect(await read("page.md")).toBe("page 1");
    expect(await read(DERIVED)).toBe(generation(1));
  }
});

it.skipIf(process.getuid?.() === 0)(
  "applies the effect and names its undo when an older backup cannot shrink",
  async () => {
    const older = await sealed(1, { [DERIVED]: generation(1) });
    await chmod(backupPath(older), 0o500);
    try {
      const { effect: applied, undo } = await applyWorkingTreeEffect({
        repositoryRoot: root,
        writes: new Map([[DERIVED, sha256(generation(2))]]),
        notice: { effect: "refresh", planId: "plan_fixture", reason: "fixture" } as never,
        apply: () => write({ [DERIVED]: generation(2) }),
      });
      expect(applied).toMatchObject({
        status: "working_tree",
        uncompactedBackups: [{ backupId: older, code: "EACCES" }],
      });
      const line = workingTreeEffectLine(applied, undo);
      expect(line).toContain(`Undo: ${undo}`);
      expect(line).toContain("Lervo could not shrink 1 backup(s) (EACCES)");
      if (applied.status !== "working_tree") throw new Error("unexpected effect");
      await restore(applied.backupId);
      expect(await read(DERIVED)).toBe(generation(1));
    } finally {
      await chmod(backupPath(older), 0o700);
    }
    await restore(older);
    expect(await read(DERIVED)).toBe(generation(0));
  },
);

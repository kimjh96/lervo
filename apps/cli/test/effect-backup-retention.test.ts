import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { resolveProjectPaths } from "@lervo/project";
import { afterEach, expect, it } from "vitest";

import {
  effectBackupKeptUntil,
  restoreEffectBackup,
  sealEffectBackup,
  takeEffectBackup,
} from "../src/effect-backup.js";

const DERIVED = ".lervo/state/knowledge/source-units.json";
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function backupIds(root: string): Promise<string[]> {
  return (await readdir(resolve(resolveProjectPaths(root).data, "backups"))).filter((name) =>
    name.startsWith("lbk_"),
  );
}

it("keeps every announced backup for its retention window, then prunes beyond the bound", async () => {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-effect-backup-retention-"));
  roots.push(root);
  const file = resolve(root, "settings.json");
  await writeFile(file, "{}\n");
  const taken = new Date("2026-11-01T00:00:00Z");
  for (let index = 0; index < 17; index += 1) {
    const backup = await takeEffectBackup({
      repositoryRoot: root,
      effect: "terminal_integration",
      reason: `fixture ${index}`,
      files: [file],
      now: new Date(taken.getTime() + index * 1_000),
    });
    await sealEffectBackup(root, backup);
  }
  // ADR-0561: an announced undo outlives the count bound until its notice's date.
  expect(await backupIds(root)).toHaveLength(17);
  expect(effectBackupKeptUntil(taken)).toBe("2026-12-01");
  await takeEffectBackup({
    repositoryRoot: root,
    effect: "terminal_integration",
    reason: "after the window",
    files: [file],
    now: new Date("2026-12-15T00:00:00Z"),
  });
  expect(await backupIds(root)).toHaveLength(16);
});

/** Applies one backed-up effect that writes `content` to each file. */
async function effect(root: string, at: number, writes: Record<string, string>): Promise<string> {
  const files = Object.keys(writes).map((path) => resolve(root, path));
  const backup = await takeEffectBackup({
    repositoryRoot: root,
    effect: "working_tree_effect",
    reason: `refresh ${at}`,
    files,
    now: new Date(Date.parse("2026-12-01T00:00:00Z") + at * 1_000),
  });
  for (const [path, content] of Object.entries(writes)) {
    await mkdir(dirname(resolve(root, path)), { recursive: true });
    await writeFile(resolve(root, path), content);
  }
  await sealEffectBackup(root, backup);
  return backup.backupId;
}

async function fixture(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-effect-backup-derived-"));
  roots.push(root);
  await mkdir(resolve(root, ".lervo/state/knowledge"), { recursive: true });
  await writeFile(resolve(root, DERIVED), "x".repeat(10_000));
  await writeFile(resolve(root, "page.md"), "page 0");
  return root;
}

async function storedBytes(root: string): Promise<number> {
  const directory = resolve(resolveProjectPaths(root).data, "backups");
  const names = await readdir(directory, { recursive: true });
  const sizes = await Promise.all(
    names
      .filter((name) => /file-\d+$/u.test(name))
      .map(async (name) => (await stat(resolve(directory, name))).size),
  );
  return sizes.reduce((sum, size) => sum + size, 0);
}

it("keeps one derived-state copy however often the same projection is refreshed", async () => {
  const root = await fixture();
  for (let index = 1; index <= 20; index += 1)
    await effect(root, index, { [DERIVED]: `${index}`.padEnd(10_000, "y") });
  expect(await storedBytes(root)).toBe(10_000);
  // A refresh that changes nothing stores nothing, and the undo of the last change still works.
  const unchanged = await readFile(resolve(root, DERIVED), "utf8");
  await effect(root, 21, { [DERIVED]: unchanged });
  expect(await storedBytes(root)).toBe(10_000);
});

it("undoes an earlier effect's own files after a later refresh rewrote its derived state", async () => {
  const root = await fixture();
  const announced = await effect(root, 1, { [DERIVED]: "one", "page.md": "page 1" });
  await effect(root, 2, { [DERIVED]: "two" });
  const restored = await restoreEffectBackup({ repositoryRoot: root, backupId: announced });
  expect(restored).toMatchObject({ restoredPaths: 1, releasedDerivedPaths: 1 });
  expect(await readFile(resolve(root, "page.md"), "utf8")).toBe("page 0");
  expect(await readFile(resolve(root, DERIVED), "utf8")).toBe("two");
});

it("keeps derived state that only one effect wrote, and refuses an undo that has none left", async () => {
  const root = await fixture();
  const other = ".lervo/state/knowledge/other.json";
  const alone = await effect(root, 1, { [other]: "written" });
  const superseded = await effect(root, 2, { [DERIVED]: "one" });
  await effect(root, 3, { [DERIVED]: "two" });
  await expect(
    restoreEffectBackup({ repositoryRoot: root, backupId: superseded }),
  ).rejects.toMatchObject({ code: "restore_conflict" });
  await restoreEffectBackup({ repositoryRoot: root, backupId: alone });
  await expect(stat(resolve(root, other))).rejects.toMatchObject({ code: "ENOENT" });
});

it("leaves the copy of an effect that is still running", async () => {
  const root = await fixture();
  const running = await takeEffectBackup({
    repositoryRoot: root,
    effect: "working_tree_effect",
    reason: "running",
    files: [resolve(root, DERIVED)],
    now: new Date("2026-12-01T00:00:00Z"),
  });
  await effect(root, 1, { [DERIVED]: "newer" });
  await restoreEffectBackup({ repositoryRoot: root, backupId: running.backupId });
  expect(await readFile(resolve(root, DERIVED), "utf8")).toBe("x".repeat(10_000));
});

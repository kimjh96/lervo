import { execFile } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { promisify } from "node:util";

import { resolveProjectPaths } from "@lervo/project";
import { sha256 } from "@lervo/repository-knowledge";
import { afterEach, beforeEach, expect, it } from "vitest";

import { restoreEffectBackup, sealEffectBackup, takeEffectBackup } from "../src/effect-backup.js";
import { applyGeneratedEffect, generatedEffectLine } from "../src/generated-effect.js";

const execute = promisify(execFile);
const INVENTORY = ".lervo/state/knowledge/current/inventory.json";
const PAGE = "docs/knowledge/index.md";
const SHARED = "AGENTS.md";

let root: string;
beforeEach(async () => {
  root = await mkdtemp(resolve(tmpdir(), "lervo-generated-effect-"));
  await execute("git", ["init", "--quiet", root]);
  await write({ ".gitignore": ".lervo/\ndocs/knowledge/\n", [INVENTORY]: "old", [PAGE]: "old" });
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
const backups = (): string => resolve(resolveProjectPaths(root).data, "backups");
const kept = async (): Promise<string[]> =>
  (await readdir(backups())).filter((name) => name.startsWith("lbk_"));

function refresh(
  contents: Record<string, string>,
  extra: { fail?: boolean; edited?: readonly string[] } = {},
) {
  return applyGeneratedEffect({
    repositoryRoot: root,
    plan: {
      operations: Object.entries(contents).map(([path, content]) => ({
        path,
        action: "update",
        desiredHash: sha256(content),
        ...(extra.edited?.includes(path) ? {} : { replacesLervoBytes: true as const }),
      })),
    },
    notice: { effect: "knowledge_migration", planId: "kplan_fixture", reason: "fixture" },
    apply: async (onWritesKept) => {
      expect(await kept()).not.toEqual([]);
      await write(contents);
      onWritesKept();
      if (extra.fail === true) throw new Error("stopped part-way");
    },
  });
}

it("keeps no copy of a refresh that changed only generated files Git ignores", async () => {
  for (let index = 1; index <= 3; index += 1) {
    const result = await refresh({ [INVENTORY]: `new ${index}`, [PAGE]: `new ${index}` });
    expect(result).toMatchObject({ undo: null, effect: { status: "rebuildable" } });
    expect(generatedEffectLine(result)).toBe(
      "Rebuilt 2 generated files that Git ignores. There is nothing to commit, and no copy is kept.",
    );
    expect(await readdir(backups())).toEqual([]);
  }
  expect(await read(PAGE)).toBe("new 3");
});

it("puts a refresh that failed part-way back", async () => {
  await expect(refresh({ [INVENTORY]: "new", [PAGE]: "new" }, { fail: true })).rejects.toThrow(
    "stopped part-way",
  );
  expect([await read(INVENTORY), await read(PAGE)]).toEqual(["old", "old"]);
});

it("keeps and names the undo when a path is not a rebuildable output", async () => {
  await write({ ".gitignore": ".lervo/\ndocs/knowledge/\nAGENTS.md\n", [SHARED]: "mine" });
  const result = await refresh({ [INVENTORY]: "new", [SHARED]: "changed" });
  const [backupId] = await kept();
  expect(result.undo).toBe(`lervo state restore ${backupId} --root ${root}`);
  expect(generatedEffectLine(result)).toContain(result.undo);
  await restoreEffectBackup({ repositoryRoot: root, backupId: backupId! });
  expect([await read(INVENTORY), await read(SHARED)]).toEqual(["old", "mine"]);
});

it("keeps the undo when the plan does not know one file's bytes as Lervo's own", async () => {
  await write({ [PAGE]: "old, and a note" });
  const result = await refresh({ [INVENTORY]: "new", [PAGE]: "new" }, { edited: [PAGE] });
  const [backupId] = await kept();
  expect(result.undo).toBe(`lervo state restore ${backupId} --root ${root}`);
  await restoreEffectBackup({ repositoryRoot: root, backupId: backupId! });
  expect([await read(INVENTORY), await read(PAGE)]).toEqual(["old", "old, and a note"]);
});

it("keeps the undo when Git tracks a generated page, which may hold someone's edit", async () => {
  await execute("git", ["-C", root, "add", "--force", PAGE]);
  await write({ [PAGE]: "edited" });
  const result = await refresh({ [PAGE]: "new" });
  expect(result.undo).not.toBeNull();
  await restoreEffectBackup({ repositoryRoot: root, backupId: (await kept())[0]! });
  expect(await read(PAGE)).toBe("edited");
});

it("keeps the undo when Git cannot say what it ignores", async () => {
  await rm(resolve(root, ".git"), { recursive: true });
  expect((await refresh({ [INVENTORY]: "new" })).undo).not.toBeNull();
});

it("leaves earlier backups and their undo alone", async () => {
  const earlier = await takeEffectBackup({
    repositoryRoot: root,
    effect: "working_tree_effect",
    reason: "announced",
    files: [resolve(root, SHARED)],
  });
  await write({ [SHARED]: "written" });
  await sealEffectBackup(root, earlier);
  await refresh({ [INVENTORY]: "new" });
  expect(await kept()).toEqual([earlier.backupId]);
  await restoreEffectBackup({ repositoryRoot: root, backupId: earlier.backupId });
  await expect(read(SHARED)).rejects.toMatchObject({ code: "ENOENT" });
});

it("deletes a released folder that an earlier run could not delete", async () => {
  const left = resolve(backups(), "lbk_0123456789abcdef01234567.released");
  await mkdir(left, { recursive: true });
  await refresh({ [INVENTORY]: "new" });
  expect(await readdir(backups())).toEqual([]);
});

it.skipIf(process.getuid?.() === 0)(
  "says that a released backup is still on disk until a later run deletes it",
  async () => {
    const left = resolve(backups(), "lbk_0123456789abcdef01234567.released");
    await mkdir(left, { recursive: true });
    await writeFile(resolve(left, "file-0"), "old");
    await chmod(left, 0o500);
    const held = await refresh({ [INVENTORY]: "new" }).finally(() => chmod(left, 0o700));
    expect(held.effect).toMatchObject({
      status: "rebuildable",
      undeletedBackups: [{ backupId: "lbk_0123456789abcdef01234567", code: "EACCES" }],
    });
    expect(generatedEffectLine(held)).toBe(
      [
        "Rebuilt 1 generated files that Git ignores. There is nothing to commit.",
        "Lervo could not delete 1 backup(s) it no longer needs (EACCES). They still take disk space, and the next effect tries again.",
      ].join("\n"),
    );
    expect((await refresh({ [INVENTORY]: "newer" })).effect).not.toHaveProperty("undeletedBackups");
    expect(await readdir(backups())).toEqual([]);
  },
);

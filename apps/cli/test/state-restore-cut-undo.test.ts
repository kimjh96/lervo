import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { sha256 } from "@lervo/repository-knowledge";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { backupsRoot } from "../src/effect-backup-manifest.js";
import { runStateCommand } from "../src/state-command.js";
import { applyWorkingTreeEffect } from "../src/working-tree-effect.js";

const cut = vi.hoisted(() => ({
  beforeMove: null as ((from: string) => Promise<void>) | null,
  off: false,
}));
// The undo ends right after it moved a file out into its folder. As in a killed process, nothing
// after that reaches the disk, whatever the code would do about a failed call.
vi.mock("node:fs/promises", async (original) => {
  const actual = await original<typeof import("node:fs/promises")>();
  const untilCut = Object.entries(actual).map(([name, member]) => [
    name,
    typeof member !== "function"
      ? member
      : async (...args: unknown[]) => {
          if (cut.off) throw new Error("cut off");
          return (member as (...args: unknown[]) => unknown)(...args);
        },
  ]);
  const renameThenCut: typeof actual.rename = async (from, to) => {
    if (cut.off) throw new Error("cut off");
    const act = cut.beforeMove;
    if (act === null || !/\/undo-[^/]+\/written-\d+$/u.test(String(to)))
      return actual.rename(from, to);
    cut.beforeMove = null;
    await act(String(from));
    await actual.rename(from, to);
    cut.off = true;
    throw new Error("cut off");
  };
  return { ...Object.fromEntries(untilCut), rename: renameThenCut } as typeof actual;
});

const PAGE = "docs/page.txt";
const OTHER = "docs/other.txt";
const [BEFORE, AFTER, SAVED] = ["before\n", "after\n", "a person's save\n"];

let root: string;
beforeEach(async () => {
  root = await mkdtemp(resolve(tmpdir(), "lervo-cut-undo-"));
  execFileSync("git", ["init", "--quiet", root]);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_cutundosave" }));
  await save(PAGE, BEFORE);
  await save(OTHER, BEFORE);
});
afterEach(async () => {
  cut.beforeMove = null;
  cut.off = false;
  await rm(root, { recursive: true, force: true });
});

const at = (path: string) => readFile(resolve(root, path), "utf8");

async function save(path: string, content: string): Promise<void> {
  const target = resolve(root, path);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(`${target}.tmp`, content);
  await rename(`${target}.tmp`, target);
}

/** Fails an effect on both pages and cuts its undo off after it took the first page out. */
async function cutUndo(beforeMove: () => Promise<void>): Promise<string> {
  await expect(
    applyWorkingTreeEffect({
      repositoryRoot: root,
      writes: new Map([PAGE, OTHER].map((path) => [path, sha256(AFTER)])),
      notice: { effect: "knowledge_migration", planId: "kplan_fixture", reason: "r" },
      apply: async (onWritesKept) => {
        await save(PAGE, AFTER);
        await save(OTHER, AFTER);
        onWritesKept();
        cut.beforeMove = beforeMove;
        throw new Error("The effect stopped.");
      },
    }),
  ).rejects.toThrow();
  expect(cut.off).toBe(true);
  cut.off = false;
  const [backupId] = await readdir(backupsRoot(root));
  return backupId!;
}

async function state(...args: string[]) {
  const [out, err]: [string[], string[]] = [[], []];
  const code = await runStateCommand(args, {
    cwd: root,
    stdout: (text) => out.push(text),
    stderr: (text) => err.push(text),
  });
  return { code, out: out.join(""), err: err.join("") };
}

async function undoFolder(): Promise<string> {
  const parent = ".lervo/state/knowledge";
  const name = (await readdir(resolve(root, parent))).find((item) => item.startsWith("undo-"));
  return `${parent}/${name}`;
}

it("names a save that a cut-off undo had taken out, and its page, and keeps it", async () => {
  const backupId = await cutUndo(() => save(PAGE, SAVED));
  const heldAt = `${await undoFolder()}/written-0`;
  const sentence = `A save of ${PAGE} made while Lervo was writing is at ${heldAt}.`;

  const restored = await state("restore", backupId, "--json");
  expect(restored.code).toBe(0);
  expect(JSON.parse(restored.out)).toMatchObject({ heldSaves: [{ path: PAGE, heldAt }] });
  expect([await at(PAGE), await at(OTHER), await at(heldAt)]).toEqual([BEFORE, BEFORE, SAVED]);

  // A refused restore names it too, so the name is not told only once.
  const again = await state("restore", backupId);
  expect(again.code).toBe(1);
  expect(again.err).toContain("already restored");
  expect(again.err).toContain(sentence);
  expect(await at(heldAt)).toBe(SAVED);
});

it("names no save when the cut-off undo had taken out only what Lervo wrote", async () => {
  const backupId = await cutUndo(async () => undefined);
  const restored = await state("restore", backupId);
  expect(restored).toMatchObject({ code: 0, err: "" });
  expect(restored.out).toMatch(/2 path\(s\)\.\n$/u);
});

it("names every taken-out file when the record of the undo cannot be read", async () => {
  const backupId = await cutUndo(() => save(PAGE, SAVED));
  const folder = await undoFolder();
  await writeFile(resolve(root, folder, ".lervo-undo.json"), "{");
  const restored = await state("restore", backupId, "--json");
  expect(JSON.parse(restored.out)).toMatchObject({
    heldSaves: [{ path: null, heldAt: `${folder}/written-0` }],
  });
});

it("does not reset the derived state, or restore an older one over it, while it holds a save", async () => {
  await save(".lervo/state/example/projection.json", "{}\n");
  const reset = JSON.parse((await state("reset", "--apply", "--json")).out) as { backupId: string };
  await cutUndo(() => save(PAGE, SAVED));
  const heldAt = `${await undoFolder()}/written-0`;
  for (const args of [
    ["reset", "--apply"],
    ["restore", reset.backupId],
  ]) {
    const refused = await state(...args);
    expect(refused.code).toBe(1);
    expect(refused.err).toContain(heldAt);
    expect(await at(heldAt)).toBe(SAVED);
  }
  await rm(resolve(root, heldAt));
  expect((await state("restore", reset.backupId)).code).toBe(0);
});

it("still answers, and names the save, when what stands in its place cannot be read", async () => {
  const backupId = await cutUndo(() => save(PAGE, SAVED));
  const heldAt = `${await undoFolder()}/written-0`;
  // Another program's file with the same prefix, which no undo made.
  await save(".lervo/state/knowledge/undo-note", "note\n");
  expect((await state("restore", backupId)).code).toBe(0);
  await rm(resolve(root, PAGE));
  await save(`${PAGE}/inner.txt`, "a folder now\n");

  const refused = await state("restore", backupId);
  expect(refused.code).toBe(1);
  expect(refused.err).toContain("already restored");
  expect(refused.err).toContain(`A save of ${PAGE} made while Lervo was writing is at ${heldAt}.`);
  expect(refused.err).toContain(".lervo/state/knowledge/undo-note may be or hold a save");
  const reset = await state("reset", "--apply");
  expect(reset.code).toBe(1);
  expect(reset.err).toContain(heldAt);
  expect(await at(heldAt)).toBe(SAVED);
});

it("names a held file that cannot be read, and does not reset the derived state over it", async () => {
  const backupId = await cutUndo(() => save(PAGE, SAVED));
  const heldAt = `${await undoFolder()}/written-0`;
  // A folder in its place cannot be read as a file, whoever runs the test.
  await rm(resolve(root, heldAt));
  await save(`${heldAt}/inner.txt`, SAVED);

  const restored = await state("restore", backupId, "--json");
  expect(restored.code).toBe(0);
  expect(JSON.parse(restored.out)).toMatchObject({ heldSaves: [{ path: PAGE, heldAt }] });
  const reset = await state("reset", "--apply");
  expect(reset.code).toBe(1);
  expect(reset.err).toContain(heldAt);
  expect(await at(`${heldAt}/inner.txt`)).toBe(SAVED);
});

it("finishes a restore whose held save belongs where a folder stands now", async () => {
  const older = await cutUndo(() => save(PAGE, SAVED));
  const heldAt = `${await undoFolder()}/written-0`;
  expect((await state("restore", older)).code).toBe(0);
  await rm(resolve(root, PAGE));
  await save(`${PAGE}/inner.txt`, "a folder now\n");
  const later = await applyWorkingTreeEffect({
    repositoryRoot: root,
    writes: new Map([[OTHER, sha256(AFTER)]]),
    notice: { effect: "knowledge_migration", planId: "kplan_later", reason: "r" },
    apply: () => save(OTHER, AFTER),
  });
  if (later.effect.status !== "working_tree") throw new Error("The effect kept no backup.");

  const restored = await state("restore", later.effect.backupId, "--json");
  expect(restored.code).toBe(0);
  expect(JSON.parse(restored.out)).toMatchObject({ heldSaves: [{ path: PAGE, heldAt }] });
  expect(await at(OTHER)).toBe(BEFORE);
});

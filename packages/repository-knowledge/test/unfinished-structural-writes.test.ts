import { cp, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, relative, resolve } from "node:path";

import { applyInitPlan, createInitPlan, lervoRelativePaths } from "@lervo/project";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const kill = vi.hoisted(() => ({ before: 0, moves: 0, reached: () => {} }));

vi.mock("../src/file-placement.js", async (original) => {
  const real = await original<typeof import("../src/file-placement.js")>();
  /** Runs the move, or never answers from the chosen one on, as in a process that was killed. */
  const move =
    <T>(act: (from: string, to: string) => Promise<T>) =>
    (from: string, to: string): Promise<T> => {
      kill.moves += 1;
      if (kill.moves !== kill.before) return act(from, to);
      kill.reached();
      return new Promise<T>(() => undefined);
    };
  return { ...real, moveAside: move(real.moveAside), placeIfFree: move(real.placeIfFree) };
});

import {
  applyKnowledgeMigrationPlan,
  createKnowledgeMigrationPlan,
  keptStructuralWriteFolders,
} from "../src/index.js";
import { sha256 } from "../src/integrity.js";
import { replacesOnlyLervoBytes } from "../src/knowledge-build-state.js";
import { recordedGeneratedKnowledgePaths } from "../src/recorded-generations.js";
import {
  createStructuralWriteFolder,
  recordStructuralWrite,
} from "../src/unfinished-structural-writes.js";

const STATE = lervoRelativePaths.knowledgeState;
/** No process has it: macOS and Linux both end below. */
const ENDED_PID = 999_999_999;
const EVERY_KILL_MS = 120_000;
/** Two kills in a row are tried at every third move, among them the swap of the manifest. */
const REPEATED_KILL_STEP = 3;
const SAVED = "# My own notes\n";

let scratch: string;
let base: string;
let copies = 0;

beforeEach(async () => {
  Object.assign(kill, { before: 0, moves: 0 });
  scratch = await mkdtemp(resolve(tmpdir(), "lervo-unfinished-write-"));
  base = resolve(scratch, "base");
  await mkdir(resolve(base, "docs/old"), { recursive: true });
  await writeFile(resolve(base, "README.md"), "# Example\n");
  await writeFile(resolve(base, "docs/old/plan.md"), "# Old plan\n\nIts rule.\n");
  await applyInitPlan(await createInitPlan({ root: base, projectId: "prj_unfinished_write" }));
  await write(base);
  // The next plan creates, updates, and deletes generated files.
  await rm(resolve(base, "docs/old"), { recursive: true });
  await addGuide(base, "The first rule.");
}, EVERY_KILL_MS);
afterEach(() => rm(scratch, { recursive: true, force: true }));

const plan = (root: string) => createKnowledgeMigrationPlan({ repositoryRoot: root });
const write = async (root: string) =>
  applyKnowledgeMigrationPlan(await plan(root), new Date(), () => undefined);

async function addGuide(root: string, rule: string, name = "guide"): Promise<void> {
  await mkdir(resolve(root, "docs/guides"), { recursive: true });
  await writeFile(resolve(root, `docs/guides/${name}.md`), `# The ${name}\n\n${rule}\n`);
}

async function copyOfBase(): Promise<string> {
  const root = resolve(scratch, `copy-${(copies += 1)}`);
  await cp(base, root, { recursive: true });
  return root;
}

/** The folders of writes: what a repository without an unfinished one does not hold. */
async function writeFolders(root: string): Promise<string[]> {
  const ended = await readdir(resolve(base, STATE));
  return (await readdir(resolve(root, STATE))).filter((name) => !ended.includes(name));
}

/** Gives a folder of this process to another one, by the process ID in its name. */
async function giveTo(pid: number, folder: string): Promise<string> {
  const given = folder.replace(`-${process.pid}-`, `-${pid}-`);
  await rename(folder, given);
  return given;
}

/** Leaves the write as a kill right before its nth move leaves it. Answers its folder. */
async function killedWrite(root: string, before: number): Promise<string> {
  const earlier = await writeFolders(root);
  const next = await plan(root);
  const reached = new Promise<void>((answer) => (kill.reached = answer));
  Object.assign(kill, { before, moves: 0 });
  const ended = applyKnowledgeMigrationPlan(next, new Date(), () => undefined);
  await Promise.race([reached, ended.then(() => Promise.reject(new Error("not killed")))]);
  Object.assign(kill, { before: 0, moves: 0 });
  const [own] = (await writeFolders(root)).filter((name) => !earlier.includes(name));
  return giveTo(ENDED_PID, resolve(root, STATE, own!));
}

/** Every generated file with its bytes. The impact report also tells what the last write was. */
async function generated(root: string): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  for (const folder of ["docs/knowledge", `${STATE}/current`])
    for (const entry of await readdir(resolve(root, folder), {
      recursive: true,
      withFileTypes: true,
    })) {
      const file = join(entry.parentPath, entry.name);
      if (entry.isFile() && entry.name !== "impact.json")
        files.set(relative(root, file), await readFile(file, "utf8"));
    }
  return files;
}

async function movesOfAWholeWrite(root: string): Promise<number> {
  kill.moves = 0;
  await write(root);
  return kill.moves;
}

const mayReplaceSomeonesWords = async (root: string) =>
  (await plan(root)).operations.filter((operation) => !replacesOnlyLervoBytes(operation));

it(
  "ends a write that was killed before any of its moves, and leaves no folder of it",
  async () => {
    const actions = new Set((await plan(base)).operations.map(({ action }) => action));
    expect([...actions]).toEqual(expect.arrayContaining(["create", "update", "delete"]));
    const whole = await copyOfBase();
    const moves = await movesOfAWholeWrite(whole);
    const expected = await generated(whole);
    for (let before = 1; before <= moves; before += 1) {
      const root = await copyOfBase();
      await killedWrite(root, before);
      expect([before, await mayReplaceSomeonesWords(root)]).toEqual([before, []]);
      await write(root);
      expect([before, await generated(root)]).toEqual([before, expected]);
      expect(await writeFolders(root)).toEqual([]);
    }
  },
  EVERY_KILL_MS,
);

it(
  "ends it also when the documents changed again and the next write was killed too",
  async () => {
    const whole = await copyOfBase();
    const moves = await movesOfAWholeWrite(whole);
    await addGuide(whole, "The second rule.", "manual");
    await write(whole);
    const expected = await generated(whole);
    for (let before = 1; before <= moves; before += REPEATED_KILL_STEP) {
      const root = await copyOfBase();
      await killedWrite(root, before);
      await addGuide(root, "The second rule.", "manual");
      // Half way, or before the first move when little was left to write.
      await killedWrite(root, before > moves / 2 ? 1 : Math.ceil(moves / 2));
      expect([before, await mayReplaceSomeonesWords(root)]).toEqual([before, []]);
      await write(root);
      expect([before, await generated(root)]).toEqual([before, expected]);
      expect(await writeFolders(root)).toEqual([]);
    }
  },
  EVERY_KILL_MS,
);

it("still takes a page that a person edited after the kill for that person's", async () => {
  const root = await copyOfBase();
  await killedWrite(root, await movesOfAWholeWrite(await copyOfBase()));
  await writeFile(resolve(root, "docs/knowledge/index.md"), SAVED);
  expect((await mayReplaceSomeonesWords(root)).map(({ path }) => path)).toEqual([
    "docs/knowledge/index.md",
  ]);
});

it("does not take a person's page for Lervo's because a killed write was to replace it", async () => {
  const root = await copyOfBase();
  const page = resolve(root, "docs/knowledge/index.md");
  await writeFile(page, `${await readFile(page, "utf8")}\nA note that a person wrote.\n`);
  const [edited] = await mayReplaceSomeonesWords(root);
  expect(edited).toMatchObject({ path: "docs/knowledge/index.md", action: "update" });
  await killedWrite(root, 1);
  expect(await mayReplaceSomeonesWords(root)).toEqual([edited]);
});

it("leaves a path that only the record names to a person's document", async () => {
  const root = await copyOfBase();
  const [page, ours] = ["docs/notes.md", "# Lervo's page\n"];
  await recordStructuralWrite(await createStructuralWriteFolder(root), [
    {
      path: page,
      action: "create",
      ownership: "lervo_generated",
      mediaType: "text/markdown",
      desiredHash: sha256(ours),
    },
  ]);
  const isGenerated = async () => (await recordedGeneratedKnowledgePaths(root)).has(page);
  await writeFile(resolve(root, page), ours);
  expect(await isGenerated()).toBe(true);
  await writeFile(resolve(root, page), SAVED);
  expect(await isGenerated()).toBe(false);
});

it("keeps the folder of a killed write that holds a person's save", async () => {
  const root = await copyOfBase();
  const folder = await killedWrite(root, 3);
  const [aside] = await readdir(resolve(folder, "aside"));
  expect(await keptStructuralWriteFolders(root)).toEqual([]);
  await writeFile(resolve(folder, "aside", aside!), SAVED);
  await write(root);
  expect(await keptStructuralWriteFolders(root)).toEqual([relative(root, folder)]);
  expect(await readFile(resolve(folder, "aside", aside!), "utf8")).toBe(SAVED);
});

it("deletes a folder without a record, and keeps one that runs or cannot be read", async () => {
  const root = await copyOfBase();
  const unreadable = await killedWrite(root, 1);
  const [record] = (await readdir(unreadable, { withFileTypes: true })).filter((entry) =>
    entry.isFile(),
  );
  await writeFile(resolve(unreadable, record!.name), "{");
  await giveTo(ENDED_PID, await createStructuralWriteFolder(root));
  const running = await giveTo(process.ppid, await createStructuralWriteFolder(root));
  await write(root);
  expect((await writeFolders(root)).sort()).toEqual(
    [running, unreadable].map((folder) => basename(folder)).sort(),
  );
  expect(await keptStructuralWriteFolders(root)).toEqual([relative(root, unreadable)]);
});

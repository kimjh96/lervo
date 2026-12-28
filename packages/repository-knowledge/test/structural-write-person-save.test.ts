import { mkdtemp, open, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { relative, resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { applyKnowledgeMigrationPlan, createKnowledgeMigrationPlan } from "../src/index.js";

const SAVED = "# My own notes\n";
let root: string;

beforeEach(async () => {
  root = await mkdtemp(resolve(tmpdir(), "lervo-structural-write-save-"));
  await writeFile(resolve(root, "README.md"), "# Example\n");
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_structural_write_save" }));
});
afterEach(() => rm(root, { recursive: true, force: true }));

const plan = () => createKnowledgeMigrationPlan({ repositoryRoot: root });
const at = (path: string) => readFile(path, "utf8");

/** A published repository with one more source, and a generated page its next plan updates. */
async function pageToUpdate(): Promise<string> {
  await applyKnowledgeMigrationPlan(await plan(), new Date(), () => undefined);
  await writeFile(resolve(root, "GUIDE.md"), "# Guide\n\nHow to begin.\n");
  const page = (await plan()).operations.find(
    ({ action, path }) => action === "update" && path.startsWith("docs/knowledge/"),
  );
  expect(page).toBeDefined();
  return resolve(root, page!.path);
}

async function saveAsNewFile(page: string): Promise<void> {
  await writeFile(`${page}.tmp`, SAVED);
  await rename(`${page}.tmp`, page);
}

it.each([
  ["as a new file", saveAsNewFile],
  ["in the same file", (page: string) => writeFile(page, SAVED)],
])("keeps a page saved %s when the write then fails", async (_, save) => {
  const page = await pageToUpdate();
  const onWritesKept = vi.fn();
  const record = async () => {
    await save(page);
    throw new Error("the record failed");
  };
  await expect(
    applyKnowledgeMigrationPlan(await plan(), new Date(), record, { onWritesKept }),
  ).rejects.toMatchObject({
    code: "knowledge_apply_failed",
    cause: { message: "the record failed" },
    message: `the record failed 1 path(s) hold a save made meanwhile, so Lervo left them as they are: ${relative(root, page)}.`,
  });
  expect(await at(page)).toBe(SAVED);
  expect(onWritesKept).not.toHaveBeenCalled();
});

it("keeps a save to a page that did not exist before a write that fails", async () => {
  const created = (await plan()).operations.find(
    ({ action, path }) => action === "create" && path.startsWith("docs/knowledge/"),
  );
  const page = resolve(root, created!.path);
  await expect(
    applyKnowledgeMigrationPlan(await plan(), new Date(), async () => {
      await saveAsNewFile(page);
      throw new Error("the record failed");
    }),
  ).rejects.toMatchObject({ code: "knowledge_apply_failed" });
  expect(await at(page)).toBe(SAVED);
});

it("keeps what an open editor writes to the replaced page when the write succeeds", async () => {
  const page = await pageToUpdate();
  const editor = await open(page, "r+");
  await applyKnowledgeMigrationPlan(await plan(), new Date(), async () => {
    await editor.truncate();
    await editor.writeFile(SAVED);
    await editor.close();
  });
  expect(await at(page)).toBe(SAVED);
});

it("keeps a page saved while a successful write is recorded", async () => {
  const page = await pageToUpdate();
  await applyKnowledgeMigrationPlan(await plan(), new Date(), () => saveAsNewFile(page));
  expect(await at(page)).toBe(SAVED);
});

it("names the place of the older save when two saves reach one page", async () => {
  const page = await pageToUpdate();
  const editor = await open(page, "r+");
  const onWritesKept = vi.fn();
  const record = async () => {
    await editor.truncate();
    await editor.writeFile("# The older save\n");
    await editor.close();
    await saveAsNewFile(page);
  };
  const failure = await applyKnowledgeMigrationPlan(await plan(), new Date(), record, {
    onWritesKept,
  }).then(
    () => null,
    (error: Error & { code: string }) => error,
  );
  expect(failure?.code).toBe("knowledge_finalization_failed");
  expect(onWritesKept).toHaveBeenCalledTimes(1);
  expect(await at(page)).toBe(SAVED);
  const keptAt = /at (\S+)\.$/u.exec(failure!.message)?.[1];
  expect(await at(resolve(root, keptAt!))).toBe("# The older save\n");
});

it("leaves no folder of its own behind", async () => {
  await pageToUpdate();
  await applyKnowledgeMigrationPlan(await plan(), new Date(), () => undefined);
  const left = await readdir(resolve(root, ".lervo/state/knowledge")).catch(() => []);
  expect(left.filter((name) => name.startsWith("apply-"))).toEqual([]);
});

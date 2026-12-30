import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { afterEach, expect, it } from "vitest";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { PREPARATION_CACHE_DIRECTORY } from "@lervo/repository-knowledge";

import { readRecordedKnowledgeLifecycle } from "../src/terminal-knowledge-lifecycle-cache.js";
import { readStoppedPreparationAttention } from "../src/stopped-preparation-attention.js";
import {
  inspectTerminalRepositoryKnowledge,
  recordRepositoryKnowledgeLifecycle,
} from "../src/terminal-knowledge-lifecycle-inspection.js";
import { captureTerminalRepositorySnapshot } from "../src/terminal-repository-snapshot.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

it("tells a recording the files moved past from one that was kept (ADR-0923)", async () => {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-lifecycle-recording-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_lifecycle_recording" }));
  const { revision: before } = await captureTerminalRepositorySnapshot(root);
  await writeFile(resolve(root, "changed.md"), "# Changed\n\nWhile the inspection ran.\n");

  // The revision the refresh captured is no longer the repository's: nothing is kept.
  expect(await recordRepositoryKnowledgeLifecycle(root, before, () => undefined)).toBe(
    "repository_changed",
  );
  expect(await readRecordedKnowledgeLifecycle({ root, repositoryRevision: before })).toBeNull();

  const { revision } = await captureTerminalRepositorySnapshot(root);
  expect(await recordRepositoryKnowledgeLifecycle(root, revision, () => undefined)).toBe(
    "recorded",
  );
  expect(
    await readRecordedKnowledgeLifecycle({ root, repositoryRevision: revision }),
  ).toMatchObject({ current: true });
});

it("leaves for attention what it could not store, until a later try stores or names it (ADR-0838)", async () => {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-lifecycle-unstored-"));
  roots.push(root);
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: root });
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_lifecycle_unstored" }));
  await writeFile(resolve(root, "guide.md"), "# Guide\n");
  execFileSync("git", ["add", "-A"], { cwd: root });
  const identity = ["-c", "user.name=Developer", "-c", "user.email=author@example.com"];
  execFileSync("git", [...identity, "commit", "-qm", "docs: start"], { cwd: root });

  let edits = 0;
  /** Edits a file, so that the inspection has something new to store, and runs it. */
  const inspectAfterEdit = async (by: "resident" | "command") => {
    await writeFile(resolve(root, "main.ts"), `export const value = ${(edits += 1)};\n`);
    const { revision: repositoryRevision } = await captureTerminalRepositorySnapshot(root);
    const told: string[] = [];
    const keepReadings = (unstored: readonly { cache: string }[]) =>
      told.push(...unstored.map(({ cache }) => cache));
    if (by === "resident")
      await recordRepositoryKnowledgeLifecycle(root, repositoryRevision, keepReadings);
    else
      await inspectTerminalRepositoryKnowledge({
        root,
        repositoryRevision,
        supplementalSources: [],
        keepReadings,
        unstoredTo: "result",
      });
    return told.sort();
  };
  const shown = async () =>
    (await readStoppedPreparationAttention([root]))
      .map(({ detail }) => detail?.split(" · ")[0])
      .sort();
  const caches = [
    "author-histories",
    "document-facts",
    "document-revisions",
    "file-reads",
    "source-units",
  ];
  const folder = resolve(root, PREPARATION_CACHE_DIRECTORY);
  await mkdir(dirname(folder), { recursive: true });
  await writeFile(folder, "not a folder\n");

  // Nobody asked the resident, so its log is not enough: the owner sees it in attention.
  expect(await inspectAfterEdit("resident")).toEqual(caches);
  expect(await shown()).toEqual(caches);
  // A command names them to whoever ran it.
  expect(await inspectAfterEdit("command")).toEqual(caches);
  expect(await shown()).toEqual([]);

  await inspectAfterEdit("resident");
  expect(await shown()).toEqual(caches);
  await rm(folder);
  expect(await inspectAfterEdit("resident")).toEqual([]);
  expect(await shown()).toEqual([]);
}, 60_000);

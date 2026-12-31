import { spawn, type ChildProcess } from "node:child_process";
import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { canonicalJson, discardInterruptedKnowledgeMaterialization } from "../src/index.js";
import { JOURNAL_NAME, transactionRoot } from "../src/materialization-journal.js";

const roots: string[] = [];
const children: ChildProcess[] = [];

afterEach(async () => {
  for (const child of children.splice(0)) child.kill();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** A root with the record of an open write; `ownerPid` null leaves a record nobody can read. */
async function openWrite(ownerPid: number | null): Promise<{ root: string; record: string }> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-materialization-discard-"));
  roots.push(root);
  const record = resolve(transactionRoot(root), JOURNAL_NAME);
  await mkdir(dirname(record), { recursive: true });
  const journal = {
    schemaVersion: 1,
    transactionType: "knowledge_materialization",
    planId: `knormplan_${"a".repeat(24)}`,
    projectId: "prj_discard",
    ownerPid,
    phase: "event_recording",
    publishedCount: 1,
    activeIndex: null,
    operations: [
      {
        path: "README.md",
        action: "create",
        beforeHash: null,
        afterHash: `sha256:${"b".repeat(64)}`,
      },
    ],
  };
  await writeFile(record, ownerPid === null ? "{broken" : `${canonicalJson(journal)}\n`);
  return { root, record };
}

function liveProcess(): number {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  children.push(child);
  return child.pid!;
}

describe("ending a write its own record cannot undo", () => {
  it("removes the record only after the files are back", async () => {
    const { root, record } = await openWrite(null);
    const putFilesBack = vi.fn(() => access(record));
    await expect(
      discardInterruptedKnowledgeMaterialization({ repositoryRoot: root, putFilesBack }),
    ).resolves.toBe(true);
    expect(putFilesBack).toHaveBeenCalledTimes(1);
    await expect(access(transactionRoot(root))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("keeps the record when the files could not go back", async () => {
    const { root, record } = await openWrite(null);
    const failure = new Error("checkout failed");
    await expect(
      discardInterruptedKnowledgeMaterialization({
        repositoryRoot: root,
        putFilesBack: () => Promise.reject(failure),
      }),
    ).rejects.toBe(failure);
    await expect(access(record)).resolves.toBeUndefined();
  });

  it("puts nothing back when another process has ended the write", async () => {
    const { root } = await openWrite(null);
    await rm(transactionRoot(root), { recursive: true });
    const putFilesBack = vi.fn(() => Promise.resolve());
    await expect(
      discardInterruptedKnowledgeMaterialization({ repositoryRoot: root, putFilesBack }),
    ).resolves.toBe(false);
    expect(putFilesBack).not.toHaveBeenCalled();
  });

  it("touches nothing while the write's owner runs", async () => {
    const { root, record } = await openWrite(liveProcess());
    const putFilesBack = vi.fn(() => Promise.resolve());
    await expect(
      discardInterruptedKnowledgeMaterialization({ repositoryRoot: root, putFilesBack }),
    ).rejects.toMatchObject({ code: "knowledge_recovery_required" });
    expect(putFilesBack).not.toHaveBeenCalled();
    await expect(access(record)).resolves.toBeUndefined();
  });
});

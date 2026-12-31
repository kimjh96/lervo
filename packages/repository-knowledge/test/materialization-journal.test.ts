import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, beforeEach, expect, it } from "vitest";

import { applyDurableKnowledgeOperations, sha256 } from "../src/index.js";
import {
  assertRecoverableJournal,
  JOURNAL_NAME,
  journalText,
  readJournal,
  transactionRoot,
  type KnowledgeMaterializationJournal,
} from "../src/materialization-journal.js";

let root: string;
beforeEach(async () => {
  root = await mkdtemp(resolve(tmpdir(), "lervo-journal-"));
});
afterEach(() => rm(root, { recursive: true, force: true }));

const PROJECT_ID = "prj_journalbounds";
const PLAN_ID = `ksmat_${"a".repeat(24)}`;
const REFUSED = { code: "knowledge_source_limit_exceeded" };

function journal(paths: readonly string[]): KnowledgeMaterializationJournal {
  return {
    schemaVersion: 1,
    transactionType: "knowledge_materialization",
    planId: PLAN_ID,
    projectId: PROJECT_ID,
    ownerPid: process.pid,
    phase: "preparing",
    publishedCount: 0,
    activeIndex: null,
    operations: paths.map((path) => ({
      path,
      action: "create",
      beforeHash: null,
      afterHash: sha256(path),
    })),
  };
}

function refused(paths: readonly string[]): boolean {
  try {
    assertRecoverableJournal(journal(paths));
    return false;
  } catch (error) {
    expect(error).toMatchObject(REFUSED);
    return true;
  }
}

/** The largest size a write is let through with; the next one is refused. */
function largestAccepted(pathsOf: (size: number) => string[]): number {
  let [accepted, over] = [1, 2];
  while (!refused(pathsOf(over))) [accepted, over] = [over, over * 2];
  while (over - accepted > 1) {
    const middle = Math.floor((accepted + over) / 2);
    if (refused(pathsOf(middle))) over = middle;
    else accepted = middle;
  }
  return accepted;
}

/** Whether recovery reads the journal of these paths at the phase where it is longest. */
async function recoveryReads(paths: readonly string[]): Promise<boolean> {
  const last = paths.length;
  await mkdir(transactionRoot(root), { recursive: true });
  await writeFile(
    resolve(transactionRoot(root), JOURNAL_NAME),
    journalText({
      ...journal(paths),
      ...{ phase: "event_recording", publishedCount: last, activeIndex: last },
    }),
  );
  return readJournal(root).then(
    () => true,
    () => false,
  );
}

const longPath = (length: number) => ["a".repeat(length)];

it.each<[string, (size: number) => string[]]>([
  ["bytes", longPath],
  ["operations", (count) => Array.from({ length: count }, (_, index) => `f${index}`)],
])("lets a write begin exactly when recovery can read its journal, by %s", async (_by, pathsOf) => {
  const largest = largestAccepted(pathsOf);
  expect(await recoveryReads(pathsOf(largest))).toBe(true);
  expect(await recoveryReads(pathsOf(largest + 1))).toBe(false);
});

it("refuses a write past what recovery reads before it changes a file", async () => {
  await applyInitPlan(await createInitPlan({ root, projectId: PROJECT_ID }));
  const content = "after\n";
  const first = "first.txt";
  await expect(
    applyDurableKnowledgeOperations({
      repositoryRoot: root,
      projectId: PROJECT_ID,
      planId: PLAN_ID,
      operations: [first, ...longPath(largestAccepted(longPath) + 1)].map((path) => ({
        path,
        action: "create" as const,
        ownership: "user" as const,
        mediaType: "text/plain" as const,
        content,
        desiredHash: sha256(content),
      })),
      receipt: { ok: true },
      recordApplied: () => undefined,
    }),
  ).rejects.toMatchObject(REFUSED);
  expect(await readdir(root)).not.toContain(first);
  await expect(readdir(transactionRoot(root))).rejects.toMatchObject({ code: "ENOENT" });
});

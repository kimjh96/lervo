import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { knowledgeStoreDirectoryOf } from "@lervo/project-storage";
import { expect, it } from "vitest";

import {
  readAgentMemoryRowsAttention,
  readKnowledgeStoreFoldAttention,
} from "../src/knowledge-store-fold-attention.js";
import { inspectOperatingAttention } from "../src/operating-attention-inspection.js";
import { repository, useSessionFixture } from "./agent-session-fixture.js";

useSessionFixture();

/** The note a knowledge store read leaves beside the store when its fold could not be kept. */
async function noted(directory: string, note: string): Promise<void> {
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, "ledger-fold-unkept.json"), note);
}

it("names the knowledge store whose fold is not kept, and why (pli_6fd8ab2c)", async () => {
  // The note was written and read by nothing, so every Git-hook gate folded the whole store again
  // without a trace.
  const { root } = await repository();
  const directory = await knowledgeStoreDirectoryOf(root);
  expect(await readKnowledgeStoreFoldAttention(root)).toEqual([]);

  await noted(
    directory,
    JSON.stringify({
      schemaVersion: 1,
      reason: "unwritable",
      bytes: null,
      code: "EACCES",
      seq: 300,
    }),
  );
  expect(await readKnowledgeStoreFoldAttention(root)).toEqual([
    {
      code: "knowledge_store_fold_unwritable",
      command:
        "let Lervo write the ledger folder of the knowledge store named in the detail; until a fold is kept, every Git-hook gate and every hook the context server does not serve folds the store's whole ledger again",
      detail: `${directory} · EACCES · at event 300`,
    },
  ]);

  await noted(
    directory,
    JSON.stringify({
      schemaVersion: 1,
      reason: "over_bound",
      bytes: 70 * 1024 * 1024,
      code: null,
      seq: 301,
    }),
  );
  expect(await readKnowledgeStoreFoldAttention(root)).toEqual([
    {
      code: "knowledge_store_fold_over_bound",
      command:
        "report it to the Lervo maintainers: the fold is larger than a fold is kept at; until a fold is kept, every Git-hook gate and every hook the context server does not serve folds the store's whole ledger again",
      detail: `${directory} · ${70 * 1024 * 1024} bytes · at event 301`,
    },
  ]);

  // A keep another process outran is named as busy, not as a fold that cannot be kept.
  await noted(
    directory,
    JSON.stringify({ schemaVersion: 1, reason: "busy", bytes: null, code: null, seq: 302 }),
  );
  expect(await readKnowledgeStoreFoldAttention(root)).toEqual([
    {
      code: "knowledge_store_fold_busy",
      command:
        "another process kept writing the fold while this one kept it; a later read keeps it again, and if the issue stays, report it to the Lervo maintainers; until a fold is kept, every Git-hook gate and every hook the context server does not serve folds the store's whole ledger again",
      detail: `${directory} · at event 302`,
    },
  ]);

  // A note that does not read is named as unknown, never taken as a kept fold.
  await noted(directory, "{");
  expect(await readKnowledgeStoreFoldAttention(root)).toMatchObject([
    { code: "knowledge_store_fold_unknown", detail: directory },
  ]);
});

it("shows the unkept knowledge store fold in the operating attention report (pli_6fd8ab2c)", async () => {
  // The report is what reads the note: without it, the note is read by nothing.
  const { root } = await repository();
  const directory = await knowledgeStoreDirectoryOf(root);
  const folds = async () =>
    (await inspectOperatingAttention({ repositoryRoot: root })).items
      .filter((item) => item.kind === "knowledge_lifecycle")
      .filter((item) => item.issueCode?.startsWith("knowledge_store_fold_"));
  expect(await folds()).toEqual([]);

  await noted(
    directory,
    JSON.stringify({ schemaVersion: 1, reason: "unwritable", bytes: null, code: "EEXIST", seq: 7 }),
  );
  expect(await folds()).toMatchObject([
    {
      issueCode: "knowledge_store_fold_unwritable",
      detail: `${directory} · EEXIST · at event 7`,
      recordedInstruction:
        "let Lervo write the ledger folder of the knowledge store named in the detail; until a fold is kept, every Git-hook gate and every hook the context server does not serve folds the store's whole ledger again",
    },
  ]);

  // A kept fold removes the note, and the item with it.
  await rm(join(directory, "ledger-fold-unkept.json"));
  expect(await folds()).toEqual([]);
}, 60_000);

it("names the rows of agents' memory that are not kept, and why (pli_2dcd4354)", async () => {
  const { root } = await repository();
  const directory = await knowledgeStoreDirectoryOf(root);
  expect(await readAgentMemoryRowsAttention(root)).toEqual([]);
  await mkdir(directory, { recursive: true });
  await writeFile(
    join(directory, "agent-memory-rows-unkept.json"),
    JSON.stringify({ schemaVersion: 1, reason: "unwritable", bytes: null, code: "EACCES", seq: 7 }),
  );
  const issue = {
    code: "agent_memory_rows_unwritable",
    command:
      "let Lervo write the agent-memory folder of the knowledge store named in the detail; until the rows are kept, every lervo agent memory show and recall reads the store's whole ledger and every agent's texts again",
    detail: `${directory} · EACCES · at event 7`,
  };
  expect(await readAgentMemoryRowsAttention(root)).toEqual([issue]);
  const rows = async () =>
    (await inspectOperatingAttention({ repositoryRoot: root })).items
      .filter((item) => item.kind === "knowledge_lifecycle")
      .filter((item) => item.issueCode?.startsWith("agent_memory_rows_"));
  expect(await rows()).toMatchObject([{ issueCode: issue.code, detail: issue.detail }]);
}, 60_000);

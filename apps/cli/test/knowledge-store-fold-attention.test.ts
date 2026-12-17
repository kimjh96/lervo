import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { knowledgeStoreDirectoryOf } from "@lervo/project-storage";
import { expect, it } from "vitest";

import { readKnowledgeStoreFoldAttention } from "../src/knowledge-store-fold-attention.js";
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
  expect(await readKnowledgeStoreFoldAttention(root)).toMatchObject([
    {
      code: "knowledge_store_fold_over_bound",
      detail: `${directory} · ${70 * 1024 * 1024} bytes · at event 301`,
    },
  ]);

  // A note that does not read is named as unknown, never taken as a kept fold.
  await noted(directory, "{");
  expect(await readKnowledgeStoreFoldAttention(root)).toMatchObject([
    { code: "knowledge_store_fold_unknown", detail: directory },
  ]);
});

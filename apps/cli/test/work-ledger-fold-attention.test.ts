import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { openProjectStorage } from "@lervo/project-storage";
import { registerRepository } from "@lervo/repository-registry";
import { afterEach, expect, it } from "vitest";

import { readWorkAttention } from "../src/work-attention.js";
import { workAttentionItems, workStep } from "../src/work-attention-items.js";
import { repository, useSessionFixture } from "./agent-session-fixture.js";

useSessionFixture();

const directories: string[] = [];

afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

const now = new Date("2026-12-17T10:00:00.000Z");

/** The note a work ledger read leaves beside the store when its fold could not be kept. */
async function noted(root: string, note: Record<string, unknown>): Promise<void> {
  const storage = await openProjectStorage(root);
  try {
    await writeFile(
      join(storage.paths.data, "work-ledger-fold-unkept.json"),
      JSON.stringify({ schemaVersion: 1, ...note }),
    );
  } finally {
    await storage.close();
  }
}

it("names a repository whose work ledger fold is not kept, and why (pli_690d21d3)", async () => {
  // Every process there read all its work events again, 227 to 287 s at ten times the owner's store,
  // and nothing said so.
  const { root } = await repository(22);
  const directory = await realpath(await mkdtemp(resolve(tmpdir(), "lervo-fold-attention-")));
  directories.push(directory);
  const registryPath = resolve(directory, "repositories.json");
  await registerRepository({ registryPath, repositoryRoot: root });
  const read = async () => {
    const storage = await openProjectStorage(root);
    try {
      return await readWorkAttention(
        storage,
        root,
        now,
        registryPath,
        resolve(directory, "work-move.json"),
      );
    } finally {
      await storage.close();
    }
  };
  expect((await read()).unkeptWorkLedgerFolds).toEqual([]);

  await noted(root, { reason: "unwritable", bytes: null, code: "EACCES", seq: 40 });
  const { unkeptWorkLedgerFolds } = await read();
  expect(unkeptWorkLedgerFolds).toEqual([
    { path: root, reason: "unwritable", bytes: null, code: "EACCES", seq: 40 },
  ]);
  const [owners] = workAttentionItems({ unkeptWorkLedgerFolds });
  // The owner's file system refused it, so the owner's step.
  expect(owners).toMatchObject({
    kind: "work_ledger_fold_unkept",
    state: "action_required",
    requiresUserAction: true,
    actionOwner: "user",
  });
  expect(owners!.instruction).toBe(
    `Lervo could not keep the work ledger fold of ${root}: the folder refused it (EACCES). Every work command there reads all its work events again, which takes longer as they grow. Let Lervo write the work-ledger folder in its data folder; the next work command keeps the fold.`,
  );
  expect(workStep(owners!)).toMatchObject({ actor: "owner", consequence: "owner_host_file" });

  await noted(root, { reason: "over_bound", bytes: 70 * 1024 * 1024, code: null, seq: 41 });
  const [lervos] = workAttentionItems(await read());
  // Lervo's own fold is too large: Lervo's debt, not the owner's step.
  expect(lervos).toMatchObject({ state: "lervo_debt", requiresUserAction: false, bytes: 73400320 });
  expect(lervos!.instruction).toContain("it is 70 MiB, larger than a fold is kept at");
  expect(workStep(lervos!)).toMatchObject({ actor: "agent", consequence: null });

  await noted(root, { reason: "something else" });
  expect((await read()).unkeptWorkLedgerFolds).toEqual([
    { path: root, reason: "unknown", bytes: null, code: null, seq: null },
  ]);
});

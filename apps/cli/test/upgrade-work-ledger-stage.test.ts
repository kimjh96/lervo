import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { ownerWrote } from "@lervo/repository-knowledge";
import { openProjectStorage } from "@lervo/project-storage";
import { moveWork, WORK_LEDGER_EVENT_TYPES } from "@lervo/repository-knowledge-runtime";
import { expect, it } from "vitest";

import { applyWorkLedgerFoldStep } from "../src/upgrade-work-ledger-stage.js";
import { CONVERSATION, repository, useSessionFixture } from "./agent-session-fixture.js";

useSessionFixture();

it("keeps the work ledger fold with the upgrading code, once per change (pli_d5b8519c)", async () => {
  // After an install the first work command in each repository folded every work event again,
  // about 20 s on the owner's store; the upgrade keeps the fold so that command reads on from it.
  const { root, juno } = await repository(22);
  const receipt = { appliedStages: [] as string[], skippedStages: [] };
  await applyWorkLedgerFoldStep(root, receipt);
  expect(receipt).toEqual({ appliedStages: [], skippedStages: [] });

  const storage = await openProjectStorage(root);
  try {
    const now = new Date().toISOString();
    const made = moveWork(
      storage,
      (ledger) =>
        ownerWrote(ledger, {
          agent: { kind: "agent", agentId: juno, workspaceId: CONVERSATION },
          itemId: `pli_${"1".repeat(24)}`,
          title: "The owner's message",
          startsTurn: true,
          now,
        }),
      { now },
    );
    expect(made.ok).toBe(true);
    await applyWorkLedgerFoldStep(root, receipt);
    expect(receipt).toEqual({ appliedStages: ["work_ledger_fold"], skippedStages: [] });
    const last = storage.events.list({ afterSeq: 0, types: WORK_LEDGER_EVENT_TYPES }).at(-1)!;
    const kept = JSON.parse(
      await readFile(join(storage.paths.data, "work-ledger", "fold.json"), "utf8"),
    ) as { seq: number; eventId: string };
    expect(kept).toMatchObject({ seq: last.seq, eventId: last.eventId });
  } finally {
    await storage.close();
  }

  await applyWorkLedgerFoldStep(root, receipt);
  expect(receipt).toEqual({ appliedStages: ["work_ledger_fold"], skippedStages: [] });
});

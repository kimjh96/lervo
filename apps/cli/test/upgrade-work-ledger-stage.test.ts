import { chmodSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import {
  applyReportStorageActivation,
  inspectEventWriterCoordinate,
  planReportStorageActivation,
  type ReportStorageEvidence,
} from "@lervo/project";
import { openProjectStorage } from "@lervo/project-storage";
import { ownerWrote } from "@lervo/repository-knowledge";
import { moveWork, WORK_LEDGER_EVENT_TYPES } from "@lervo/repository-knowledge-runtime";
import { afterEach, expect, it, vi } from "vitest";

import {
  applyWorkLedgerFoldStep,
  keepRepositoryLedgerFold,
} from "../src/upgrade-work-ledger-stage.js";
import { CONVERSATION, repository, useSessionFixture } from "./agent-session-fixture.js";

useSessionFixture();

const opened = vi.hoisted(() => ({ fail: null as Error | null }));
vi.mock("@lervo/project-storage", async (original) => {
  const actual = await original<typeof import("@lervo/project-storage")>();
  return {
    ...actual,
    openReadOnlyProjectStorage: async (root: string) => {
      if (opened.fail !== null) throw opened.fail;
      return actual.openReadOnlyProjectStorage(root);
    },
  };
});

afterEach(() => {
  opened.fail = null;
});

/**
 * Records one owner message for `agentId` in the work ledger of the store at `root`, so a step that
 * keeps the ledger's fold has a work event to keep it at. Answers the store's data directory.
 */
async function recordOwnerMessage(
  root: string,
  agentId: string,
  workspaceId: string,
): Promise<string> {
  const storage = await openProjectStorage(root);
  try {
    const now = new Date().toISOString();
    const made = moveWork(
      storage,
      (ledger) =>
        ownerWrote(ledger, {
          agent: { kind: "agent", agentId, workspaceId },
          itemId: `pli_${"1".repeat(24)}`,
          title: "The owner's message",
          startsTurn: true,
          now,
        }),
      { now },
    );
    expect(made.ok).toBe(true);
    return storage.paths.data;
  } finally {
    await storage.close();
  }
}

const receipt = () => ({
  appliedStages: [] as string[],
  skippedStages: [] as Array<{ stage: string; reason: string }>,
});

it("keeps the work ledger fold with the upgrading code, once per change (pli_d5b8519c)", async () => {
  // After an install the first work command in each repository folded every work event again,
  // about 20 s on the owner's store; the upgrade keeps the fold so that command reads on from it.
  const { root, juno } = await repository(22);
  const kept = receipt();
  await applyWorkLedgerFoldStep(root, kept);
  expect(kept).toEqual({ appliedStages: [], skippedStages: [] });

  const data = await recordOwnerMessage(root, juno, CONVERSATION);
  await applyWorkLedgerFoldStep(root, kept);
  expect(kept).toEqual({ appliedStages: ["work_ledger_fold"], skippedStages: [] });
  const storage = await openProjectStorage(root);
  try {
    const last = storage.events.list({ afterSeq: 0, types: WORK_LEDGER_EVENT_TYPES }).at(-1)!;
    // Each code keeps its own fold file, named by its identity (pli_e601212c).
    const [file] = readdirSync(join(data, "work-ledger")).filter((name) =>
      /^fold-[0-9a-f]{64}\.sqlite$/u.test(name),
    );
    const fold = new DatabaseSync(join(data, "work-ledger", file!), { readOnly: true });
    try {
      expect(
        fold.prepare("SELECT seq, event_id AS eventId FROM fold_heads ORDER BY seq DESC").get(),
      ).toMatchObject({ seq: last.seq, eventId: last.eventId });
    } finally {
      fold.close();
    }
  } finally {
    await storage.close();
  }

  await applyWorkLedgerFoldStep(root, kept);
  expect(kept).toEqual({ appliedStages: ["work_ledger_fold"], skippedStages: [] });
});

/** Selects a newer store format, which the next open to write raises the store to. */
async function selectNewerFormat(root: string): Promise<void> {
  const writer = await inspectEventWriterCoordinate(root);
  const evidence: ReportStorageEvidence = {
    schemaVersion: 1,
    projectId: writer.projectId,
    observedAt: new Date().toISOString(),
    writerCoordinateHash: writer.contentHash!,
    readers: writer.coordinate.activationEvidence!.readers.map(
      ({ readerId, peerIdentityHash }) => ({
        readerId,
        peerIdentityHash,
        artifactHash: `sha256:${"a".repeat(64)}`,
        readableStorageFormats: [3, 4],
      }),
    ),
    rollback: { artifactHash: `sha256:${"b".repeat(64)}`, readableStorageFormats: [3, 4] },
  };
  const plan = await planReportStorageActivation({ repositoryRoot: root, evidence });
  await applyReportStorageActivation({ plan, approval: plan.planId, currentEvidence: evidence });
}

function storeFormat(data: string): unknown {
  const database = new DatabaseSync(join(data, "events.sqlite"), { readOnly: true });
  try {
    return database.prepare("PRAGMA user_version").get();
  } finally {
    database.close();
  }
}

it("keeps the fold of a store in an older format and leaves the format as it is (ADR-0950)", async () => {
  // A host upgrade keeps folds before the release runs. Raising the format there would shut the
  // release that still serves the store out of it, and so would a return to that release.
  const { root, juno } = await repository(22);
  const data = await recordOwnerMessage(root, juno, CONVERSATION);
  await selectNewerFormat(root);
  expect(storeFormat(data)).toMatchObject({ user_version: 3 });

  expect(await keepRepositoryLedgerFold(root)).toEqual({ fold: "kept" });
  expect(storeFormat(data)).toMatchObject({ user_version: 3 });

  // The same store is raised by an open to write, so the fold above did meet an older format.
  await (await openProjectStorage(root)).close();
  expect(storeFormat(data)).toMatchObject({ user_version: 4 });
});

it("makes no store for a repository that has none", async () => {
  const { root, juno } = await repository(22);
  const data = await recordOwnerMessage(root, juno, CONVERSATION);
  for (const name of readdirSync(data).filter((entry) => entry.startsWith("events.sqlite")))
    rmSync(join(data, name));
  expect(await keepRepositoryLedgerFold(root)).toEqual({ fold: "no_events" });
  expect(existsSync(join(data, "events.sqlite"))).toBe(false);
});

it.each([
  ["a file stands where its folder goes", (folder: string) => writeFileSync(folder, "x")],
  ["its folder may not be written", (folder: string) => mkdirSync(folder, { mode: 0o000 })],
])(
  "skips with why when %s, and never throws into the upgrade (pli_fd699609)",
  async (_situation, block) => {
    // A cleanup that threw here stopped `lervo upgrade --apply` before its host and retention stages.
    const { root, juno } = await repository(22);
    const data = await recordOwnerMessage(root, juno, CONVERSATION);
    const folder = join(data, "work-ledger");
    rmSync(folder, { recursive: true, force: true });
    block(folder);
    const skipped = receipt();
    try {
      await applyWorkLedgerFoldStep(root, skipped);
    } finally {
      if (existsSync(folder)) chmodSync(folder, 0o700);
    }
    expect(skipped).toEqual({
      appliedStages: [],
      skippedStages: [{ stage: "work_ledger_fold", reason: "work_ledger_fold_unwritable" }],
    });
  },
);

it("skips with the error's code when the store does not open, and never throws (pli_fd699609)", async () => {
  const { root } = await repository(22);
  opened.fail = Object.assign(new Error("database is locked"), { code: "SQLITE_BUSY" });
  const skipped = receipt();
  await applyWorkLedgerFoldStep(root, skipped);
  expect(skipped.skippedStages).toEqual([
    { stage: "work_ledger_fold", reason: "work_ledger_fold_failed:SQLITE_BUSY" },
  ]);
  opened.fail = new TypeError("no code");
  await applyWorkLedgerFoldStep(root, skipped);
  expect(skipped.skippedStages.at(-1)).toEqual({
    stage: "work_ledger_fold",
    reason: "work_ledger_fold_failed:TypeError",
  });
});

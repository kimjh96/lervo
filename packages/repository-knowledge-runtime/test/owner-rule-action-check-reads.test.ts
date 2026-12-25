// ADR-0855 section 6: the scan reads the action check records a schema-29 writer appended, after
// the sequence number it starts from, page by page, and keeps those whose time is in the window,
// a replayed record with an earlier time included.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { FileSystemCas } from "@lervo/cas";
import { SQLiteEventStore } from "@lervo/event-store-sqlite";
import {
  applyInitPlan,
  createInitPlan,
  loadProjectManifest,
  resolveProjectPaths,
} from "@lervo/project";
import type { ProjectStorage } from "@lervo/project-storage";
import { afterEach, expect, it } from "vitest";

import {
  recordKnowledgeActionCheck,
  type KnowledgeActionCheck,
} from "../src/knowledge-action-check.js";
import { scanActionCheckRecords } from "../src/owner-rule-action-check-reads.js";

const roots: string[] = [];
const opened: { close(): unknown }[] = [];
afterEach(async () => {
  await Promise.all(opened.splice(0).map((handle) => handle.close()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function project(): Promise<ProjectStorage> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-action-check-reads-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_action_checks1" }));
  const paths = resolveProjectPaths(root);
  const events = await SQLiteEventStore.open({
    path: paths.eventDatabase,
    projectId: (await loadProjectManifest(root)).projectId,
    writableEventSchemaVersion: 29,
  });
  opened.push(events);
  return {
    manifest: await loadProjectManifest(root),
    paths,
    events,
    artifacts: await FileSystemCas.open(paths.cas),
    writableEventSchemaVersion: 29,
    close: async () => {},
  };
}

const check = (outcome: "allowed" | "failed_open", checkId?: string): KnowledgeActionCheck =>
  ({
    actor: "agent",
    sessionDigest: `sha256:${"a".repeat(64)}`,
    checkoutDigest: `sha256:${"b".repeat(64)}`,
    action: "commit",
    enforcementPoint: "git_hook",
    acknowledgedRuleSetDigest: null,
    currentRuleSetDigest: null,
    versionVerification: "verified",
    outcome,
    ...(outcome === "failed_open"
      ? { failure: { cause: "deadline", ...(checkId === undefined ? {} : { checkId }) } }
      : checkId === undefined
        ? {}
        : { checkId }),
  }) as KnowledgeActionCheck;

const window = { from: "2026-12-21T00:00:00.000Z", to: "2026-12-22T00:00:00.000Z" };

it("reads the window's records after the start, a replay appended later with its earlier time included", async () => {
  const storage = await project();
  recordKnowledgeActionCheck(storage, check("allowed"), new Date("2026-12-20T23:00:00.000Z"));
  recordKnowledgeActionCheck(
    storage,
    check("allowed", "chk_0"),
    new Date("2026-12-21T09:00:00.000Z"),
  );
  recordKnowledgeActionCheck(
    storage,
    check("failed_open", "chk_1"),
    new Date("2026-12-21T10:00:00.000Z"),
  );
  // A replayed marker line: appended after the others with the time the line names.
  recordKnowledgeActionCheck(
    storage,
    check("failed_open"),
    new Date("2026-12-21T08:00:00.000Z"),
    1,
  );
  const all = scanActionCheckRecords(storage, { ...window, afterSeq: 0 });
  expect(all.records.map((record) => [record.occurredAt, record.outcome, record.checkId])).toEqual([
    ["2026-12-21T09:00:00.000Z", "allowed", "chk_0"],
    ["2026-12-21T10:00:00.000Z", "failed_open", "chk_1"],
    ["2026-12-21T08:00:00.000Z", "failed_open", null],
  ]);
  expect(all.records[1]).toMatchObject({ failedOpenCause: "deadline", lateOutcome: null });
  expect(all.throughSeq).not.toBeNull();

  const seqs = storage.events
    .list({ afterSeq: 0, limit: 10, types: ["knowledge.action.checked"] })
    .map((event) => event.seq);
  const later = scanActionCheckRecords(storage, { ...window, afterSeq: seqs[2]! });
  expect(later.records.map((record) => record.occurredAt)).toEqual(["2026-12-21T08:00:00.000Z"]);
  expect(later).toMatchObject({ afterSeq: seqs[2], throughSeq: seqs[3] });

  expect(scanActionCheckRecords(storage, { ...window, afterSeq: seqs[3]! })).toEqual({
    records: [],
    afterSeq: seqs[3],
    throughSeq: null,
  });
});

it("reads past a full page", async () => {
  const storage = await project();
  for (let index = 0; index < 1_001; index += 1)
    recordKnowledgeActionCheck(
      storage,
      check("allowed"),
      new Date(Date.parse("2026-12-21T09:00:00.000Z") + index * 1_000),
    );
  const scan = scanActionCheckRecords(storage, { ...window, afterSeq: 0 });
  expect(scan.records).toHaveLength(1_001);
});

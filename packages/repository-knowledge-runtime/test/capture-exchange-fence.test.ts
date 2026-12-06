import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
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
import {
  assignWork,
  finishWork,
  handWork,
  ownerWrote,
  type WorkAgent,
} from "@lervo/repository-knowledge";
import { afterEach, expect, it } from "vitest";

import { residentWakeKey } from "../src/convergence-queue-observation.js";
import {
  captureExchangeFence,
  readCaptureExchangeWait,
  writeCaptureExchangeWait,
} from "../src/instruction-capture-exchange-wait.js";
import { INSTRUCTION_CAPTURE_ROOT } from "../src/instruction-capture-private-file.js";
import { moveWork } from "../src/work-record-store.js";

const roots: string[] = [];
const opened: ProjectStorage[] = [];
afterEach(async () => {
  await Promise.all(opened.splice(0).map((storage) => storage.close()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const now = "2026-12-06T06:00:00.000Z";
const id = (n: number) => `pli_${n.toString(16).padStart(24, "0")}`;
const agent = (name: string): WorkAgent => ({
  kind: "agent",
  agentId: `agt_${name}`,
  workspaceId: "wsp_room",
});
const [yuna, juno, orin] = [agent("yuna"), agent("juno"), agent("orin")];

async function storage(): Promise<ProjectStorage> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-exchange-fence-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_exchange_fence" }));
  const paths = resolveProjectPaths(root);
  const manifest = await loadProjectManifest(root);
  const events = await SQLiteEventStore.open({
    path: paths.eventDatabase,
    projectId: manifest.projectId,
    writableEventSchemaVersion: 22,
  });
  const opened_: ProjectStorage = {
    manifest,
    paths,
    writableEventSchemaVersion: 22,
    events,
    artifacts: await FileSystemCas.open(paths.cas),
    close: async () => events.close(),
  };
  opened.push(opened_);
  return opened_;
}

/** The owner's open record, id(1), and a teammate's work, id(2), in the same room. */
function records(store: ProjectStorage): void {
  moveWork(
    store,
    (ledger) =>
      ownerWrote(ledger, { agent: yuna, itemId: id(1), title: "Owner", startsTurn: true, now }),
    { now },
  );
  moveWork(
    store,
    (ledger) =>
      assignWork(ledger, {
        itemId: id(2),
        by: yuna,
        to: juno,
        parentId: id(1),
        title: "Work",
        doneWhen: "Done",
        after: [],
        now,
      }),
    { now },
  );
}

const key = (store: ProjectStorage) =>
  residentWakeKey(
    store.events,
    true,
    captureExchangeFence(store, readCaptureExchangeWait(store.paths.repositoryRoot)),
  );

it("wakes for a change of the record the owner's messages wait for, not for other records (ADR-0736)", async () => {
  const store = await storage();
  records(store);
  await writeCaptureExchangeWait(store.paths.repositoryRoot, Date.parse(now) + 600_000, [id(1)]);
  expect(readCaptureExchangeWait(store.paths.repositoryRoot).records).toEqual([id(1)]);
  const before = key(store);
  // A teammate's work changes hands. On 0.87.0 every such change woke a full cycle while the
  // owner's messages waited, which they did nearly all the time.
  moveWork(store, (ledger) => handWork(ledger, { itemId: id(2), by: juno, to: orin }), { now });
  expect(key(store)).toBe(before);
  // The owner's record closes, which releases its waiting messages for assessment.
  const result = { commit: null, branch: null, verdict: null, messageDigest: null };
  moveWork(
    store,
    (ledger) => finishWork(ledger, { itemId: id(2), by: orin, turnItemId: id(2), result, now }),
    { now },
  );
  moveWork(
    store,
    (ledger) => finishWork(ledger, { itemId: id(1), by: yuna, turnItemId: id(1), result, now }),
    { now },
  );
  expect(key(store)).not.toBe(before);
});

it("counts every record change when the waiting records are unknown, as before (ADR-0736)", async () => {
  const store = await storage();
  records(store);
  const file = resolve(store.paths.repositoryRoot, INSTRUCTION_CAPTURE_ROOT, "exchange-wait.json");
  // Records the caller could not name are written as unknown, never as none.
  await writeCaptureExchangeWait(store.paths.repositoryRoot, Date.parse(now) + 600_000, null);
  expect(readCaptureExchangeWait(store.paths.repositoryRoot)).toMatchObject({ records: null });
  // A file an earlier release wrote names no records.
  await mkdir(resolve(file, ".."), { recursive: true });
  await writeFile(file, JSON.stringify({ schemaVersion: 1, releaseAt: now }));
  expect(readCaptureExchangeWait(store.paths.repositoryRoot)).toMatchObject({
    waiting: true,
    records: null,
  });
  const before = key(store);
  moveWork(store, (ledger) => handWork(ledger, { itemId: id(2), by: juno, to: orin }), { now });
  expect(key(store)).not.toBe(before);
  // With nothing waiting, no record change counts.
  await writeCaptureExchangeWait(store.paths.repositoryRoot, null, []);
  const idle = key(store);
  moveWork(store, (ledger) => handWork(ledger, { itemId: id(2), by: orin, to: juno }), { now });
  expect(key(store)).toBe(idle);
});

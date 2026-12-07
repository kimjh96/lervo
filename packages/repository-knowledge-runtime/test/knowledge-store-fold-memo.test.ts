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
import type { AgentMemoryEntry } from "@lervo/repository-knowledge";
import { afterEach, expect, it } from "vitest";

import { recordAgentMemory } from "../src/agent-memory-store.js";
import { acknowledgeKnowledge } from "../src/knowledge-acknowledgement.js";
import { readKnowledgeStore } from "../src/knowledge-store.js";
import { draft } from "../src/knowledge-store-events.js";

const roots: string[] = [];
const opened: { close(): unknown }[] = [];
afterEach(async () => {
  await Promise.all(opened.splice(0).map((handle) => handle.close()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** Two handles on one store, as a context server and the knowledge worker each hold one. */
async function twoHandles(): Promise<[ProjectStorage, ProjectStorage]> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-fold-memo-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_fold_memo_0001" }));
  const paths = resolveProjectPaths(root);
  const manifest = await loadProjectManifest(root);
  const handle = async (): Promise<ProjectStorage> => {
    const events = await SQLiteEventStore.open({
      path: paths.eventDatabase,
      projectId: manifest.projectId,
      writableEventSchemaVersion: 21,
    });
    opened.push(events);
    return {
      manifest,
      paths,
      events,
      artifacts: await FileSystemCas.open(paths.cas),
      writableEventSchemaVersion: 21,
      close: async () => {},
    };
  };
  return [await handle(), await handle()];
}

const entry = (subject: string): AgentMemoryEntry => ({
  schemaVersion: 1,
  agentId: `agt_${"a".repeat(24)}`,
  workspaceId: null,
  subject,
  kind: "decision",
  text: `Decided ${subject}.`,
  scope: { paths: [], actions: ["merge"] },
  source: { origin: "agent_record", sessionDigest: null, workDigest: null, evidence: [] },
  anchors: [],
  closesOn: [],
  level: "agent",
  recordedAt: "2026-12-06T08:00:00.000Z",
});

// A store keeps its last ledger fold until a later ledger event exists (pli_2936fbd1). The memo
// matters when another process publishes: the knowledge worker writes while a context server reads
// through the store it already opened. A check that only noticed this handle's own writes would
// hand back the version the context server read first.
it("folds again once another handle publishes, and reuses the fold until then", async () => {
  const [reader, writer] = await twoHandles();
  const first = readKnowledgeStore(reader);
  expect(first.version).toBe(0);
  expect(readKnowledgeStore(reader)).toBe(first);

  await recordAgentMemory(writer, {
    entry: entry("merge/style"),
    checkEvidence: async () => ({ verdict: "verified" }),
  });
  const second = readKnowledgeStore(reader);
  expect(second.version).toBe(1);

  await recordAgentMemory(writer, {
    entry: entry("merge/order"),
    checkEvidence: async () => ({ verdict: "verified" }),
  });
  expect(readKnowledgeStore(reader).version).toBe(2);
  expect(readKnowledgeStore(reader)).toBe(readKnowledgeStore(reader));
});

/** `storage` with a count of the ledger rows its reads list. */
function counted(storage: ProjectStorage): { storage: ProjectStorage; rows: () => number } {
  let rows = 0;
  const events = new Proxy(storage.events, {
    get(target, property) {
      if (property === "list")
        return (query: Parameters<typeof target.list>[0]) => {
          const page = target.list(query);
          rows += page.length;
          return page;
        };
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === "function" ? (value as () => unknown).bind(target) : value;
    },
  });
  return { storage: { ...storage, events }, rows: () => rows };
}

const acknowledge = (storage: ProjectStorage, session: number) =>
  acknowledgeKnowledge(storage, {
    sessionDigest: `sha256:${session.toString(16).padStart(64, "0")}`,
    agentId: `agt_${"a".repeat(24)}`,
    version: 0,
    appliedRuleIds: [],
    checkoutRuleSetDigest: `sha256:${"c".repeat(64)}`,
    now: new Date("2026-12-07T10:00:00.000Z"),
  });

// A read used to fold the whole ledger again after every write, so each write cost the store's
// history and a six-month store spent seconds per lesson (pli_1592bd40). It now folds on from its
// last fold: a read after one write lists that write and the one it ends at, however long the store.
it("folds a read after a write on from its last fold, to the ledger a fresh read folds", async () => {
  const [handle, other] = await twoHandles();
  const { storage, rows } = counted(handle);
  for (let session = 1; session <= 300; session += 1) acknowledge(storage, session);
  readKnowledgeStore(storage);
  const before = rows();
  acknowledge(storage, 301);
  const ledger = readKnowledgeStore(storage);
  // acknowledge reads once before it writes, and the read after it lists the new event too.
  expect(rows() - before).toBeLessThanOrEqual(3);
  expect(ledger.acknowledgements.size).toBe(301);
  expect(ledger).toEqual(readKnowledgeStore(other));
});

// A transaction rolled back after a read in it loses an event the fold already holds, and the next
// write takes the lost event's sequence. A read that only looked past that sequence would keep the
// lost event and miss the new one.
it("folds from the start again when the event its last fold ends at was rolled back", async () => {
  const [storage, other] = await twoHandles();
  acknowledge(storage, 1);
  const lost = draft(storage, "knowledge.delivery.acknowledged", {
    sessionDigest: `sha256:${"e".repeat(64)}`,
    agentId: `agt_${"a".repeat(24)}`,
    version: 0,
    ruleSetDigest: `sha256:${"c".repeat(64)}`,
    appliedRuleIds: [],
    occurredAt: "2026-12-07T10:00:00.000Z",
  });
  expect(() =>
    storage.events.transact((transaction) => {
      transaction.append(lost);
      expect(readKnowledgeStore(storage).acknowledgements.has(`sha256:${"e".repeat(64)}`)).toBe(
        true,
      );
      throw new Error("rolled back");
    }),
  ).toThrow("rolled back");
  acknowledge(other, 2);
  const ledger = readKnowledgeStore(storage);
  expect([...ledger.acknowledgements.keys()].sort()).toEqual([
    `sha256:${"1".padStart(64, "0")}`,
    `sha256:${"2".padStart(64, "0")}`,
  ]);
  expect(ledger).toEqual(readKnowledgeStore(other));
});

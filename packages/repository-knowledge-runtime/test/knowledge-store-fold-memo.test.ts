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
import { readKnowledgeStore } from "../src/knowledge-store.js";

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

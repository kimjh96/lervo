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
import { afterEach, describe, expect, it } from "vitest";

import { recordClosedPlanItem } from "../src/agent-memory-closure.js";
import { readAgentMemory, type AgentMemoryEvidenceCheck } from "../src/agent-memory-store.js";

const roots: string[] = [];
const opened: { close(): unknown }[] = [];
afterEach(async () => {
  await Promise.all(opened.splice(0).map((handle) => handle.close()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const agentId = `agt_${"a".repeat(24)}`;
const verified: AgentMemoryEvidenceCheck = async () => ({ verdict: "verified" });
const now = new Date("2026-12-01T12:00:00.000Z");

async function project(): Promise<ProjectStorage> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-memory-closure-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_memory_closure1" }));
  const paths = resolveProjectPaths(root);
  const events = await SQLiteEventStore.open({
    path: paths.eventDatabase,
    projectId: (await loadProjectManifest(root)).projectId,
    writableEventSchemaVersion: 21,
  });
  opened.push(events);
  return {
    manifest: await loadProjectManifest(root),
    paths,
    events,
    artifacts: await FileSystemCas.open(paths.cas),
    writableEventSchemaVersion: 21,
    close: async () => {},
  };
}

describe("results Lervo observes (ADR-0693)", () => {
  it("records a plan item a turn closed as the agent's result", async () => {
    const storage = await project();
    const itemId = `pli_${"c".repeat(24)}`;
    expect(
      await recordClosedPlanItem({
        storage,
        agentId,
        workspaceId: null,
        sessionDigest: `sha256:${"d".repeat(64)}`,
        item: { itemId, title: "Ship schema 21" },
        checkEvidence: verified,
        now,
      }),
    ).toBe(true);
    expect((await readAgentMemory(storage, agentId)).entries[0]?.entry).toMatchObject({
      subject: `plan/${"c".repeat(24)}`,
      kind: "result",
      text: "Ship schema 21",
      source: { origin: "observed", evidence: [{ kind: "plan_item", itemId }] },
    });
  });
});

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
import {
  agentMemoryItemId,
  type AgentMemoryEntry,
  type AgentMemoryWait,
  type Anchor,
} from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it } from "vitest";

import { recordAgentMemory, type AgentMemoryEvidenceCheck } from "../src/agent-memory-store.js";
import { readAgentMemory } from "../src/agent-memory-store.js";
import { commitmentWaitChecks } from "../src/commitment-wait-checks.js";

const roots: string[] = [];
const opened: { close(): unknown }[] = [];
afterEach(async () => {
  await Promise.all(opened.splice(0).map((handle) => handle.close()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const juno = `agt_${"a".repeat(24)}`;
const orin = `agt_${"b".repeat(24)}`;
const verified: AgentMemoryEvidenceCheck = async () => ({ verdict: "verified" });
const since = "2026-12-01T11:00:00.000Z";

async function project(schema: 20 | 21 = 21): Promise<ProjectStorage> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-commitment-wait-checks-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_commitment_checks" }));
  const paths = resolveProjectPaths(root);
  const events = await SQLiteEventStore.open({
    path: paths.eventDatabase,
    projectId: (await loadProjectManifest(root)).projectId,
    writableEventSchemaVersion: schema,
  });
  opened.push(events);
  return {
    manifest: await loadProjectManifest(root),
    paths,
    events,
    artifacts: await FileSystemCas.open(paths.cas),
    writableEventSchemaVersion: schema,
    close: async () => {},
  };
}

const waitOn = (event: AgentMemoryWait["event"], anchor: Anchor | null): AgentMemoryWait =>
  event === "room_answered"
    ? { event, anchor: null, fromAgentId: orin, conversationId: null, since }
    : { event, anchor, fromAgentId: null, conversationId: null, since };

function commitment(subject: string, wait: AgentMemoryWait, owner = juno): AgentMemoryEntry {
  return {
    schemaVersion: 1,
    agentId: owner,
    workspaceId: `wsp_${"c".repeat(24)}`,
    subject,
    kind: "commitment",
    text: `Work on ${subject}.`,
    scope: { paths: [], actions: [] },
    source: { origin: "agent_record", sessionDigest: null, workDigest: null, evidence: [] },
    anchors: [],
    closesOn: [],
    waitsOn: wait,
    level: "agent",
    recordedAt: "2026-12-01T10:00:00.000Z",
  };
}

describe("session start's wait labels (ADR-0696)", () => {
  async function checks(
    entries: AgentMemoryEntry[],
    answers: Parameters<typeof commitmentWaitChecks>[0]["answers"] = [],
  ) {
    const storage = await project();
    for (const entry of entries)
      await recordAgentMemory(storage, { entry, checkEvidence: verified });
    const { entries: all } = await readAgentMemory(storage, null);
    const check = commitmentWaitChecks({ all, answers });
    return (subject: string, owner = juno) =>
      check({
        itemId: agentMemoryItemId(owner, subject),
        entry: all.find((stored) => stored.itemId === agentMemoryItemId(owner, subject))!.entry,
      });
  }

  it("labels each wait as the wait function decides it", async () => {
    const answer = waitOn("room_answered", null);
    const label = await checks(
      [
        commitment("answer/9", answer),
        commitment("answer/7", { ...answer, since: "2026-12-01T11:45:00.000Z" }),
      ],
      [{ fromAgentId: orin, toAgentId: juno, deliveredAt: "2026-12-01T11:30:00.000Z" }],
    );
    expect(label("answer/9")).toEqual({ happened: true });
    expect(label("answer/7")).toEqual({ happened: false });
  });

  it("names a wait two agents hold after an unfinished hand-off with its reason", async () => {
    const shared = waitOn("room_answered", null);
    const label = await checks([
      commitment("review/8", shared),
      commitment("review/8", shared, orin),
    ]);
    expect(label("review/8", orin)).toEqual({ unchecked: "handoff_incomplete" });
  });
});

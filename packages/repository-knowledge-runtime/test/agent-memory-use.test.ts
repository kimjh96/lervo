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
import { knowledgeRuleSetDigest, type AgentMemoryEntry } from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it } from "vitest";

import { recordAgentMemory } from "../src/agent-memory-store.js";
import { measureAgentMemoryUse } from "../src/agent-memory-use.js";
import { KnowledgeStoreError } from "../src/knowledge-store.js";
import { acknowledgeKnowledge } from "../src/knowledge-acknowledgement.js";
import {
  recordKnowledgeDelivery,
  recordKnowledgeDeliveryObservation,
} from "../src/knowledge-store-delivery.js";

/** The digest of an empty rule set, as a checkout with no rule files names it. */
const NO_RULES = knowledgeRuleSetDigest([]);

const roots: string[] = [];
const opened: { close(): unknown }[] = [];
afterEach(async () => {
  await Promise.all(opened.splice(0).map((handle) => handle.close()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const agentId = `agt_${"a".repeat(24)}`;
const session = (letter: string) => `sha256:${letter.repeat(64)}`;

async function project(writer: 20 | 21 = 21): Promise<ProjectStorage> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-memory-use-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_memory_use0001" }));
  const paths = resolveProjectPaths(root);
  const events = await SQLiteEventStore.open({
    path: paths.eventDatabase,
    projectId: (await loadProjectManifest(root)).projectId,
    writableEventSchemaVersion: writer,
  });
  opened.push(events);
  return {
    manifest: await loadProjectManifest(root),
    paths,
    events,
    artifacts: await FileSystemCas.open(paths.cas),
    writableEventSchemaVersion: writer,
    close: async () => {},
  };
}

const entry: AgentMemoryEntry = {
  schemaVersion: 1,
  agentId,
  workspaceId: null,
  subject: "apps/layout",
  kind: "decision",
  text: "Keep one command per module.",
  scope: { paths: ["apps/"], actions: [] },
  source: { origin: "agent_record", sessionDigest: null, workDigest: null, evidence: [] },
  anchors: [],
  closesOn: [],
  level: "agent",
  recordedAt: "2026-12-01T10:00:00.000Z",
};

function deliver(
  storage: ProjectStorage,
  sessionDigest: string,
  itemId: string,
  form: "subject" | "text",
) {
  recordKnowledgeDelivery(storage, {
    sessionDigest,
    agentId,
    adapter: "claude",
    turnDigest: session("9"),
    version: 1,
    trigger: form === "subject" ? "session_start" : "tool_call",
    decision: "context",
    selectedRuleIds: [],
    loadedRuleIds: [],
    omittedRules: [],
    outputCharacters: 10,
    memory: {
      selectedMemoryIds: [itemId],
      loadedMemory: [{ itemId, form, anchors: "none" }],
      omittedMemory: [],
    },
  });
}

describe("measuring agent memory (ADR-0693)", () => {
  it("counts shown subject lines apart, and uses only what an acknowledgement names", async () => {
    const storage = await project();
    const { itemId } = await recordAgentMemory(storage, {
      entry,
      checkEvidence: async () => ({ verdict: "verified" }),
    });
    deliver(storage, session("1"), itemId, "subject");
    deliver(storage, session("1"), itemId, "text");
    deliver(storage, session("2"), itemId, "text");
    deliver(storage, session("3"), itemId, "text");
    // Session 3 acknowledged rules alone: its memory stays unacknowledged, never "used none".
    await acknowledgeKnowledge(storage, {
      sessionDigest: session("3"),
      agentId,
      version: 1,
      appliedRuleIds: [],
      checkoutRuleSetDigest: NO_RULES,
      checkoutRules: [],
    });
    await acknowledgeKnowledge(storage, {
      sessionDigest: session("1"),
      agentId,
      version: 1,
      appliedRuleIds: [],
      checkoutRuleSetDigest: NO_RULES,
      checkoutRules: [],
      appliedMemoryIds: [itemId],
    });
    recordKnowledgeDeliveryObservation(storage, {
      sessionDigest: session("1"),
      turnDigest: session("9"),
      version: 1,
      observedRuleIds: [],
      unknownRuleIds: [],
      observedMemoryIds: [itemId],
      unknownMemoryIds: [],
    });
    const use = await measureAgentMemoryUse(storage);
    expect(use.byAgent[agentId]).toEqual({
      loaded: 1,
      used: 1,
      usedShare: 1,
      loadedUnacknowledged: 2,
      shown: 1,
    });
    expect(use.bySubject[`${agentId}/apps/layout`]).toMatchObject({ used: 1, shown: 1 });
  });

  it("keeps one observation per delivery named, and says whether it is new (ADR-0900)", async () => {
    const storage = await project();
    const observe = (delivery?: string) =>
      recordKnowledgeDeliveryObservation(
        storage,
        {
          sessionDigest: session("1"),
          turnDigest: session("9"),
          version: 1,
          observedRuleIds: [],
          unknownRuleIds: [],
          observedMemoryIds: [],
          unknownMemoryIds: [],
        },
        new Date("2026-12-22T00:00:00.000Z"),
        delivery,
      );
    expect(["a", "a", "b"].map(observe)).toEqual([true, false, true]);
    expect(
      storage.events.list({ afterSeq: 0, limit: 10, types: ["knowledge.delivery.observed"] }),
    ).toHaveLength(2);
  });

  it("records no memory acknowledgement or observation below schema 21", async () => {
    const storage = await project(20);
    await expect(
      acknowledgeKnowledge(storage, {
        sessionDigest: session("1"),
        agentId,
        version: 0,
        appliedRuleIds: [],
        checkoutRuleSetDigest: NO_RULES,
        checkoutRules: [],
        appliedMemoryIds: [`memory_${"a".repeat(24)}`],
      }),
    ).rejects.toThrow(KnowledgeStoreError);
  });
});

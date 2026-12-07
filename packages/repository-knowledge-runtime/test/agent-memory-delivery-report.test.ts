// ADR-0726 "Agent memory performance": the memory measures a delivery records at schema 24, and
// what the report reads back for delivery size, selection cost, store size by week, and notices.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { FileSystemCas } from "@lervo/cas";
import { SQLiteEventStore } from "@lervo/event-store-sqlite";
import {
  applyInitPlan,
  createInitPlan,
  loadProjectManifest,
  recordEffectNotice,
  resolveProjectPaths,
} from "@lervo/project";
import type { ProjectStorage } from "@lervo/project-storage";
import {
  serializeAgentMemoryEntry,
  sha256,
  type AgentMemoryEntry,
} from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it } from "vitest";

import {
  countAgentMemoryGrowthNotices,
  readAgentMemoryDeliveryMeasures,
  readAgentMemoryStoreSizes,
} from "../src/agent-memory-delivery-report.js";
import { recordAgentMemory } from "../src/agent-memory-store.js";
import { recordKnowledgeDelivery, type KnowledgeDeliveryRecord } from "../src/knowledge-store.js";

const roots: string[] = [];
const opened: { close(): unknown }[] = [];
afterEach(async () => {
  await Promise.all(opened.splice(0).map((handle) => handle.close()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function project(writer: 23 | 24): Promise<ProjectStorage> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-memory-measures-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_memory_measure1" }));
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

const juno = `agt_${"2".repeat(24)}`;
const noel = `agt_${"4".repeat(24)}`;
const memoryId = `mem_${"a".repeat(24)}`;

function delivery(
  turn: string,
  measures: Pick<KnowledgeDeliveryRecord, "memoryCharacters" | "memorySelection">,
  trigger: KnowledgeDeliveryRecord["trigger"] = "tool_call",
): KnowledgeDeliveryRecord {
  return {
    sessionDigest: sha256("session"),
    agentId: juno,
    adapter: "claude",
    turnDigest: sha256(turn),
    version: 1,
    trigger,
    decision: "context",
    selectedRuleIds: [],
    loadedRuleIds: [],
    omittedRules: [],
    outputCharacters: 400,
    memory: { selectedMemoryIds: [memoryId], loadedMemory: [], omittedMemory: [] },
    ...measures,
  };
}

const recorded = (storage: ProjectStorage) =>
  storage.events
    .list({ afterSeq: 0, limit: 10, types: ["knowledge.delivery.recorded"] })
    .map(({ schemaVersion, payload }) => {
      const { memoryCharacters, memorySelection } = payload as Record<string, unknown>;
      return { schemaVersion, memoryCharacters, memorySelection };
    });

const time = { wallMicroseconds: 1_800, cpuMicroseconds: 900 };

describe("memory measures on a delivery (schema 24)", () => {
  it("records memory characters and selection time at 24, and the rest at the store's version", async () => {
    const storage = await project(24);
    recordKnowledgeDelivery(
      storage,
      delivery("a", { memoryCharacters: 312, memorySelection: time }),
    );
    // A delivery recorded before the hook read memory carries no time, and so no schema 24 field.
    recordKnowledgeDelivery(storage, delivery("b", {}));
    expect(recorded(storage)).toEqual([
      { schemaVersion: 24, memoryCharacters: 312, memorySelection: time },
      { schemaVersion: 21, memoryCharacters: undefined, memorySelection: undefined },
    ]);
  });

  it("leaves the measures out below schema 24 and still records the delivery", async () => {
    const storage = await project(23);
    recordKnowledgeDelivery(
      storage,
      delivery("a", { memoryCharacters: 312, memorySelection: time }),
    );
    // A launch keeps schema 23 and its trigger when the measures cannot be written.
    recordKnowledgeDelivery(storage, delivery("b", { memorySelection: time }, "launch"));
    expect(recorded(storage)).toEqual([
      { schemaVersion: 21, memoryCharacters: undefined, memorySelection: undefined },
      { schemaVersion: 23, memoryCharacters: undefined, memorySelection: undefined },
    ]);
  });

  it("reads the window's deliveries with their hook, and null for a measure not recorded", async () => {
    const storage = await project(24);
    const at = (iso: string) => new Date(iso);
    recordKnowledgeDelivery(
      storage,
      delivery("a", { memoryCharacters: 10 }),
      at("2026-12-01T00:00:00Z"),
    );
    recordKnowledgeDelivery(
      storage,
      delivery("b", { memoryCharacters: 20, memorySelection: time }),
      at("2026-12-02T00:00:00Z"),
    );
    recordKnowledgeDelivery(storage, delivery("c", {}), at("2026-12-02T01:00:00Z"));
    recordKnowledgeDelivery(
      storage,
      delivery("d", { memoryCharacters: 40 }),
      at("2026-12-03T00:00:00Z"),
    );

    expect(
      readAgentMemoryDeliveryMeasures(storage, {
        since: "2026-12-02T00:00:00.000Z",
        until: "2026-12-03T00:00:00.000Z",
      }),
    ).toEqual([
      {
        trigger: "tool_call",
        hook: `${sha256("session")}\0${sha256("b")}`,
        occurredAt: "2026-12-02T00:00:00.000Z",
        memoryCharacters: 20,
        memorySelection: time,
      },
      {
        trigger: "tool_call",
        hook: `${sha256("session")}\0${sha256("c")}`,
        occurredAt: "2026-12-02T01:00:00.000Z",
        memoryCharacters: null,
        memorySelection: null,
      },
    ]);
  });
});

function entry(
  agentId: string,
  subject: string,
  text: string,
  recordedAt: string,
): AgentMemoryEntry {
  return {
    schemaVersion: 1,
    agentId,
    workspaceId: null,
    subject,
    kind: "decision",
    text,
    scope: { paths: ["apps/**"], actions: [] },
    source: { origin: "agent_record", sessionDigest: null, workDigest: null, evidence: [] },
    anchors: [],
    closesOn: [],
    level: "agent",
    recordedAt,
  };
}

const record = (storage: ProjectStorage, memory: AgentMemoryEntry) =>
  recordAgentMemory(storage, {
    entry: memory,
    checkEvidence: async () => ({ verdict: "verified" }),
  });

const bytes = (memory: AgentMemoryEntry) => serializeAgentMemoryEntry(memory).byteLength;

describe("live agent memory at each instant", () => {
  it("replays the versions dated before each instant, counting an item's latest text once", async () => {
    const storage = await project(24);
    // A memory version is dated when its entry was said, so Noel's entry, stored last, is the
    // earliest: the replay is by date, not a prefix of the ledger.
    const first = entry(
      juno,
      "apps/layout",
      "Keep one command per module.",
      "2026-12-02T00:00:00Z",
    );
    const longer = entry(
      juno,
      "apps/layout",
      "Keep one command per module, and its usage beside it.",
      "2026-12-09T00:00:00Z",
    );
    const tests = entry(noel, "apps/tests", "Run each touched test twice.", "2026-12-01T12:00:00Z");
    // An entry at rest is no live memory, so it adds nothing to the size.
    const resting = {
      ...entry(juno, "apps/old", "Keep the old layout.", "2026-12-01T06:00:00Z"),
      dormant: { reason: "retired", at: "2026-12-01T06:00:00.000Z" },
    } satisfies AgentMemoryEntry;
    await record(storage, first);
    await record(storage, longer);
    await record(storage, tests);
    await record(storage, resting);
    const [start, one, two] = [
      "2026-12-01T00:00:00.000Z",
      "2026-12-08T00:00:00.000Z",
      "2026-12-15T00:00:00.000Z",
    ];

    const sizes = await readAgentMemoryStoreSizes(storage, [two, start, one]);

    expect(sizes).toEqual([
      { at: start, entries: 0, bytes: 0, byAgent: {} },
      {
        at: one,
        entries: 2,
        bytes: bytes(first) + bytes(tests),
        byAgent: {
          [juno]: { entries: 1, bytes: bytes(first) },
          [noel]: { entries: 1, bytes: bytes(tests) },
        },
      },
      {
        at: two,
        entries: 2,
        bytes: bytes(longer) + bytes(tests),
        byAgent: {
          [juno]: { entries: 1, bytes: bytes(longer) },
          [noel]: { entries: 1, bytes: bytes(tests) },
        },
      },
    ]);
  });
});

describe("growth notices in the window", () => {
  it("counts agent_memory_growing notices in [since, until) only", async () => {
    const storage = await project(24);
    const root = storage.paths.repositoryRoot;
    const notice = (noticeId: string, effect: string, occurredAt: string) =>
      recordEffectNotice(root, {
        noticeId,
        occurredAt,
        effect,
        targets: [juno],
        reason: "Agent memory grew four weeks in a row.",
        crossCheck: { reviewers: [], verdict: "measured" },
        undo: "lervo agent memory list",
      });
    await notice("agent_memory_growing:a:2026-W49", "agent_memory_growing", "2026-12-02T00:00:00Z");
    await notice("agent_memory_growing:a:2026-W50", "agent_memory_growing", "2026-12-09T00:00:00Z");
    await notice("other", "terminal_integration", "2026-12-03T00:00:00Z");
    await notice("agent_memory_growing:a:2026-W48", "agent_memory_growing", "2026-11-30T00:00:00Z");

    expect(
      await countAgentMemoryGrowthNotices(root, {
        since: "2026-12-01T00:00:00.000Z",
        until: "2026-12-09T00:00:00.000Z",
      }),
    ).toBe(1);
  });
});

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
import { afterEach, describe, expect, it } from "vitest";

import { recallAgentMemory } from "../src/agent-memory-recall.js";
import { recordAgentMemory } from "../src/agent-memory-store.js";

const roots: string[] = [];
const opened: { close(): unknown }[] = [];
afterEach(async () => {
  await Promise.all(opened.splice(0).map((handle) => handle.close()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const agentId = `agt_${"a".repeat(24)}`;
const other = `agt_${"b".repeat(24)}`;
const here = `wsp_${"c".repeat(24)}`;

async function project(): Promise<ProjectStorage> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-memory-recall-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_memory_recall01" }));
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

function entry(overrides: Partial<AgentMemoryEntry>): AgentMemoryEntry {
  return {
    schemaVersion: 1,
    agentId,
    workspaceId: here,
    subject: "parser/style",
    kind: "decision",
    text: "Parsers return numbers.",
    scope: { paths: [], actions: [] },
    source: { origin: "agent_record", sessionDigest: null, workDigest: null, evidence: [] },
    anchors: [],
    closesOn: [],
    level: "agent",
    recordedAt: "2026-12-01T10:00:00.000Z",
    ...overrides,
  };
}

describe("recall of an agent's own memory (ADR-0693)", () => {
  it("finds current and replaced entries by subject and text, for the asking agent only", async () => {
    const storage = await project();
    const verified = async () => ({ verdict: "verified" as const });
    await recordAgentMemory(storage, { entry: entry({}), checkEvidence: verified });
    await recordAgentMemory(storage, {
      entry: entry({ text: "Parsers return strings now." }),
      checkEvidence: verified,
    });
    await recordAgentMemory(storage, {
      entry: entry({ agentId: other, text: "Parsers return arrays." }),
      checkEvidence: verified,
    });
    const found = await recallAgentMemory(storage, {
      agentId,
      query: "parsers return",
      conversationId: null,
      limit: 5,
    });
    expect(found.map((item) => [item.entry.text, item.current])).toEqual([
      ["Parsers return strings now.", true],
      ["Parsers return numbers.", false],
    ]);
    expect(
      await recallAgentMemory(storage, {
        agentId,
        query: "parsers",
        conversationId: `wsp_${"d".repeat(24)}`,
        limit: 5,
      }),
    ).toEqual([]);
    expect(
      await recallAgentMemory(storage, { agentId, query: "", conversationId: null, limit: 5 }),
    ).toEqual([]);
  });
});

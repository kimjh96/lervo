import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { FileSystemCas } from "@lervo/cas";
import { SQLiteEventStore } from "@lervo/event-store-sqlite";
import {
  applyInitPlan,
  createInitPlan,
  loadProjectManifest,
  resolveProjectPaths,
} from "@lervo/project";
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  agentMemoryItemId,
  serializeAgentMemoryEntry,
  sha256,
  type AgentMemoryEntry,
} from "@lervo/repository-knowledge";
import { afterEach, expect, it, vi } from "vitest";

import { UNKEPT_OWNERS_LIMIT } from "../src/agent-memory-owners.js";
import { readKnowledgeStore, writeKnowledge } from "../src/knowledge-store.js";

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const agentId = `agt_${"a".repeat(24)}`;
const other = `agt_${"b".repeat(24)}`;

/** A store kept in a directory of its own, as the host store is. */
async function store(): Promise<KnowledgeStoreStorage & { directory: string }> {
  const temporary = async (name: string) => {
    const path = await mkdtemp(resolve(tmpdir(), name));
    cleanups.push(() => rm(path, { recursive: true, force: true }));
    return path;
  };
  const root = await temporary("lervo-memory-owners-");
  const directory = await temporary("lervo-memory-owners-store-");
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_memory_owners01" }));
  const paths = resolveProjectPaths(root);
  const manifest = await loadProjectManifest(root);
  const events = await SQLiteEventStore.open({
    path: paths.eventDatabase,
    projectId: manifest.projectId,
    writableEventSchemaVersion: 21,
  });
  cleanups.push(() => events.close());
  return {
    manifest,
    events,
    artifacts: await FileSystemCas.open(paths.cas),
    writableEventSchemaVersion: 21,
    directory,
    close: async () => {},
  };
}

function entry(agent: string, subject: string): AgentMemoryEntry {
  return {
    schemaVersion: 1,
    agentId: agent,
    workspaceId: null,
    subject,
    kind: "decision",
    text: `Fold the ledger for ${subject}.`,
    scope: { paths: [], actions: [] },
    source: { origin: "agent_record", sessionDigest: null, workDigest: null, evidence: [] },
    anchors: [],
    closesOn: [],
    level: "agent",
    recordedAt: "2026-12-01T10:00:00.000Z",
  };
}

async function publish(storage: KnowledgeStoreStorage, entries: AgentMemoryEntry[]) {
  const contents = new Map<string, Uint8Array>();
  const changes = entries.map((of) => {
    const bytes = serializeAgentMemoryEntry(of);
    contents.set(sha256(bytes), bytes);
    const itemId = agentMemoryItemId(of.agentId, of.subject);
    return { itemId, kind: "agent_memory" as const, contentHash: sha256(bytes) };
  });
  const baseVersion = readKnowledgeStore(storage).version;
  const requestId = `kwr_${sha256(`write ${baseVersion}`).slice(7, 31)}`;
  const decision = await writeKnowledge(storage, {
    request: { requestId, origin: "lervo", baseVersion, afterRequestIds: [], changes },
    contents,
    writer: "local",
  });
  expect(decision.outcome).toBe("publish");
}

/** What a new process reads of `agent`'s memory, and how many texts it opens for it. */
async function readInNewProcess(storage: KnowledgeStoreStorage, agent: string | null) {
  vi.resetModules();
  const { readAgentMemory } = await import("../src/agent-memory-read.js");
  const get = vi.spyOn(storage.artifacts, "get");
  try {
    const { entries, unreadable } = await readAgentMemory(storage, agent);
    return {
      subjects: entries.map((stored) => stored.entry.subject).sort(),
      unreadable,
      opened: get.mock.calls.length,
    };
  } finally {
    get.mockRestore();
  }
}

const mine = ["mine/one", "mine/two"];
/** More of another agent's entries than a read leaves unkept. */
const theirs = Array.from({ length: UNKEPT_OWNERS_LIMIT }, (_, count) => `theirs/${count}`);
const ownersFile = (directory: string) => join(directory, "agent-memory", "owners.json");
const note = (directory: string) => join(directory, "agent-memory-owners-unkept.json");

async function filled() {
  const storage = await store();
  await publish(storage, [
    ...mine.map((subject) => entry(agentId, subject)),
    ...theirs.map((subject) => entry(other, subject)),
  ]);
  return storage;
}

it("opens one agent's texts alone once the owners are kept (pli_dd8c5c87)", async () => {
  const storage = await filled();
  const all = mine.length + theirs.length;
  expect(await readInNewProcess(storage, agentId)).toEqual({
    subjects: mine,
    unreadable: [],
    opened: all,
  });
  expect(await readInNewProcess(storage, agentId)).toEqual({
    subjects: mine,
    unreadable: [],
    opened: mine.length,
  });
  // A new entry's owner is not kept yet, so its text says it: only it is opened besides.
  await publish(storage, [entry(agentId, "mine/three"), entry(other, "theirs/new")]);
  expect(await readInNewProcess(storage, agentId)).toEqual({
    subjects: [...mine, "mine/three"].sort(),
    unreadable: [],
    opened: mine.length + 2,
  });
  expect((await readInNewProcess(storage, other)).subjects).toHaveLength(theirs.length + 1);
  expect((await readInNewProcess(storage, null)).subjects).toHaveLength(all + 2);
});

it("reads every text again when the owners' file is gone or damaged", async () => {
  const storage = await filled();
  await readInNewProcess(storage, agentId);
  const path = ownersFile(storage.directory);
  const whole = readFileSync(path, "utf8");
  for (const damage of [
    () => rmSync(path),
    () => writeFileSync(path, whole.slice(0, -20)),
    () => writeFileSync(path, whole.replace(other, "someone")),
  ]) {
    damage();
    expect(await readInNewProcess(storage, agentId)).toEqual({
      subjects: mine,
      unreadable: [],
      opened: mine.length + theirs.length,
    });
    expect(readFileSync(path, "utf8")).toBe(whole);
  }
});

it("names an unreadable text of the agent, and none known to be another's", async () => {
  const storage = await filled();
  await readInNewProcess(storage, agentId);
  const get = storage.artifacts.get.bind(storage.artifacts);
  const lost = [entry(agentId, mine[0]!), entry(other, theirs[0]!)].map(
    (of) => `lervo-cas://sha256/${sha256(serializeAgentMemoryEntry(of)).slice(7)}`,
  );
  storage.artifacts.get = async (uri) => {
    if (lost.includes(uri)) throw new Error("damaged");
    return get(uri);
  };
  const read = await readInNewProcess(storage, agentId);
  expect(read.subjects).toEqual([mine[1]]);
  expect(read.unreadable).toEqual([agentMemoryItemId(agentId, mine[0]!)]);
});

it("answers and notes why when the owners cannot be kept, until they are", async () => {
  const storage = await filled();
  const folder = join(storage.directory, "agent-memory");
  mkdirSync(folder);
  chmodSync(folder, 0o500);
  expect((await readInNewProcess(storage, agentId)).subjects).toEqual(mine);
  expect(JSON.parse(readFileSync(note(storage.directory), "utf8"))).toMatchObject({
    reason: "unwritable",
    code: "EACCES",
  });
  chmodSync(folder, 0o700);
  expect((await readInNewProcess(storage, agentId)).subjects).toEqual(mine);
  expect(existsSync(ownersFile(storage.directory))).toBe(true);
  expect(existsSync(note(storage.directory))).toBe(false);
});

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

async function publish(
  storage: KnowledgeStoreStorage,
  entries: AgentMemoryEntry[],
  itemIdOf = (of: AgentMemoryEntry) => agentMemoryItemId(of.agentId, of.subject),
) {
  const contents = new Map<string, Uint8Array>();
  const changes = entries.map((of) => {
    const bytes = serializeAgentMemoryEntry(of);
    contents.set(sha256(bytes), bytes);
    return { itemId: itemIdOf(of), kind: "agent_memory" as const, contentHash: sha256(bytes) };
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
async function readInNewProcess(
  storage: KnowledgeStoreStorage,
  agent: string | null,
  subject?: string,
) {
  vi.resetModules();
  const { readAgentMemory } = await import("../src/agent-memory-read.js");
  const get = vi.spyOn(storage.artifacts, "get");
  try {
    const { entries, unreadable } = await readAgentMemory(storage, agent, subject);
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

it("opens only the text on a subject, and those whose subject no ID says (pli_c5bdf349)", async () => {
  const storage = await filled();
  await readInNewProcess(storage, agentId);
  const one = { subjects: ["mine/one"], unreadable: [], opened: 1 };
  expect(await readInNewProcess(storage, agentId, "mine/one")).toEqual(one);
  expect(await readInNewProcess(storage, agentId, "theirs/1")).toEqual({
    subjects: [],
    unreadable: [],
    opened: 0,
  });
  // A risen lesson's ID says neither its agent nor its subject, so its text is opened to tell.
  await publish(storage, [entry(agentId, "mine/risen")], () => `memory_${"f".repeat(24)}`);
  expect(await readInNewProcess(storage, agentId, "mine/risen")).toEqual({
    subjects: ["mine/risen"],
    unreadable: [],
    opened: 1,
  });
  expect(await readInNewProcess(storage, agentId, "mine/one")).toEqual({ ...one, opened: 2 });
});

it("takes a read of one subject for nothing more in the same process", async () => {
  const storage = await filled();
  vi.resetModules();
  const { readAgentMemory } = await import("../src/agent-memory-read.js");
  const subjects = async (agent: string | null, subject?: string) =>
    (await readAgentMemory(storage, agent, subject)).entries.map((of) => of.entry.subject).sort();
  expect(await subjects(agentId, "mine/one")).toEqual(["mine/one"]);
  expect(await subjects(agentId)).toEqual(mine);
  // The texts it passed over stay remembered, so the next whole read opens none again.
  expect(await subjects(agentId, "mine/one")).toEqual(["mine/one"]);
  const get = vi.spyOn(storage.artifacts, "get");
  expect(await subjects(agentId)).toEqual(mine);
  expect(get).not.toHaveBeenCalled();
  get.mockRestore();
  expect(await subjects(null)).toHaveLength(mine.length + theirs.length);
  // Answered from the remembered read of every agent, the subject still narrows it.
  expect(await subjects(agentId, "mine/two")).toEqual(["mine/two"]);
});

it("asks for many texts together, and never for more than the store takes at once", async () => {
  const storage = await filled();
  const get = storage.artifacts.get.bind(storage.artifacts);
  let open = 0;
  let most = 0;
  const spy = vi.spyOn(storage.artifacts, "get").mockImplementation(async (uri) => {
    most = Math.max(most, (open += 1));
    try {
      return await get(uri);
    } finally {
      open -= 1;
    }
  });
  try {
    vi.resetModules();
    const { readAgentMemory } = await import("../src/agent-memory-read.js");
    expect((await readAgentMemory(storage, null)).entries).toHaveLength(66);
  } finally {
    spy.mockRestore();
  }
  expect(most).toBe(64);
});

it("reads every text again when the owners' file is gone or damaged", async () => {
  const storage = await filled();
  await readInNewProcess(storage, agentId);
  const path = ownersFile(storage.directory);
  const whole = readFileSync(path, "utf8");
  const mineId = agentMemoryItemId(agentId, mine[0]!);
  for (const damage of [
    () => rmSync(path),
    () => writeFileSync(path, whole.slice(0, -20)),
    // Well formed, but it gives the agent's own entry to another agent.
    () => writeFileSync(path, whole.replace(`"${mineId}","${agentId}"`, `"${mineId}","${other}"`)),
  ]) {
    damage();
    expect(existsSync(path) && readFileSync(path, "utf8")).not.toBe(whole);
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

it("reads each agent and every agent in turn in one process", async () => {
  const storage = await filled();
  vi.resetModules();
  const { readAgentMemory } = await import("../src/agent-memory-read.js");
  const count = async (agent: string | null) =>
    (await readAgentMemory(storage, agent)).entries.length;
  const all = mine.length + theirs.length;
  expect(await count(null)).toBe(all);
  expect(existsSync(ownersFile(storage.directory))).toBe(false);
  // A read of one agent keeps the owners also when the texts are remembered from the read of all.
  expect(await count(agentId)).toBe(mine.length);
  expect(existsSync(ownersFile(storage.directory))).toBe(true);
  await publish(storage, [entry(agentId, "mine/new"), entry(other, "theirs/new")]);
  // What one agent's read opened is not taken for the read of all.
  expect(await count(agentId)).toBe(mine.length + 1);
  expect(await count(other)).toBe(theirs.length + 1);
  expect(await count(null)).toBe(all + 2);
});

it("keeps no owner for an item whose ID is not its agent's and subject's", async () => {
  const storage = await filled();
  // A risen lesson's ID names its level and role, so another agent's text may replace it.
  const itemId = `memory_${"f".repeat(24)}`;
  await publish(storage, [entry(agentId, "mine/risen")], () => itemId);
  await readInNewProcess(storage, agentId);
  const kept = readFileSync(ownersFile(storage.directory), "utf8");
  expect(kept).toContain(agentMemoryItemId(agentId, mine[0]!));
  expect(kept).not.toContain(itemId);
  await publish(storage, [entry(other, "theirs/risen")], () => itemId);
  expect((await readInNewProcess(storage, other)).subjects).toContain("theirs/risen");
  expect((await readInNewProcess(storage, agentId)).subjects).toEqual(mine);
});

it("drops the owners of items the store never held, as after a restore", async () => {
  const before = await filled();
  await readInNewProcess(before, agentId);
  const restored = { ...(await store()), directory: before.directory };
  const subjects = Array.from({ length: UNKEPT_OWNERS_LIMIT }, (_, count) => `restored/${count}`);
  await publish(
    restored,
    subjects.map((subject) => entry(agentId, subject)),
  );
  expect((await readInNewProcess(restored, agentId)).subjects).toEqual([...subjects].sort());
  const kept = readFileSync(ownersFile(before.directory), "utf8");
  expect(kept).toContain(agentMemoryItemId(agentId, subjects[0]!));
  expect(kept).not.toContain(agentMemoryItemId(agentId, mine[0]!));
});

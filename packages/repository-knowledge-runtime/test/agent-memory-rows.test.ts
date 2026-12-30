import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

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

import { AgentMemoryRowsPlace } from "../src/agent-memory-rows-database.js";
import {
  readAgentMemoryRows,
  readKnowledgeStoreHead,
  readUnsearchedAgentMemory,
} from "../src/agent-memory-rows.js";
import { appendKnowledgeStoreEvent } from "../src/knowledge-store-events.js";
import {
  readKnowledgeStore,
  recordKnowledgeStoreEvent,
  writeKnowledge,
} from "../src/knowledge-store.js";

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
  const root = await temporary("lervo-memory-rows-");
  const directory = await temporary("lervo-memory-rows-store-");
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_memory_rows01" }));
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
/** With `mine`, more than are asked for at once. */
const theirs = Array.from({ length: 64 }, (_, count) => `theirs/${count}`);
const rowsFile = (directory: string) => join(directory, "agent-memory", "rows-2.sqlite");
const note = (directory: string) => join(directory, "agent-memory-rows-unkept.json");

/** Runs `sql` on the kept rows and answers what `all` finds, as another process would. */
function inRows(directory: string, sql: string, ...values: string[]) {
  const database = new DatabaseSync(rowsFile(directory));
  try {
    return database.prepare(sql).all(...values);
  } finally {
    database.close();
  }
}

async function filled() {
  const storage = await store();
  await publish(storage, [
    ...mine.map((subject) => entry(agentId, subject)),
    ...theirs.map((subject) => entry(other, subject)),
  ]);
  return storage;
}

it("opens one agent's texts alone once the owners are known (pli_dd8c5c87)", async () => {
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

it("opens a new text of a known item for its own agent alone", async () => {
  const storage = await filled();
  await readInNewProcess(storage, agentId);
  await publish(storage, [{ ...entry(agentId, mine[0]!), text: "A newer text." }]);
  expect((await readInNewProcess(storage, other)).opened).toBe(theirs.length);
  expect(await readInNewProcess(storage, agentId)).toEqual({
    subjects: mine,
    unreadable: [],
    opened: mine.length,
  });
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
  // A risen lesson's ID says neither its agent nor its subject, so its agent's read opens its text.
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

const mineId = agentMemoryItemId(agentId, mine[0]!);
const change = (directory: string, sql: string) =>
  inRows(directory, `${sql} WHERE item_id = ?`, mineId);
const give = (itemId: string, owner: string) => (directory: string) =>
  inRows(directory, "UPDATE items SET owner = ? WHERE item_id = ?", owner, itemId);

it.each<[string, (directory: string) => void]>([
  ["is gone", (directory) => rmSync(rowsFile(directory))],
  ["is no database", (directory) => writeFileSync(rowsFile(directory), "not one. ".repeat(200))],
  // Well formed, but the agent's own entry is another agent's, or no agent's, or gone, or other.
  ["gives the agent's item to another", give(mineId, other)],
  ["gives the agent's item to nobody", give(mineId, "")],
  [
    "gives the agent's item to another's text",
    (directory) => change(directory, `UPDATE items SET proven = 0, owner = '${other}'`),
  ],
  ["gives another's item to nobody", give(agentMemoryItemId(other, theirs[0]!), "")],
  [
    "has tables of another form",
    (directory) => inRows(directory, "ALTER TABLE items RENAME COLUMN version TO at_version"),
  ],
  ["holds no number", (directory) => inRows(directory, "UPDATE owners SET held = 'zz'")],
  ["lost the agent's item", (directory) => change(directory, "DELETE FROM items")],
  ["lost the item's version", (directory) => change(directory, "DELETE FROM versions")],
  ["forgot whose the item is", (directory) => change(directory, "UPDATE items SET proven = 0")],
  [
    "lost the item's text",
    (directory) => change(directory, "UPDATE items SET content_hash = NULL"),
  ],
  [
    "names another text for the item",
    (directory) => change(directory, `UPDATE items SET content_hash = '${sha256("older")}'`),
  ],
])("makes the rows again when their file %s", async (_name, damage) => {
  const storage = await filled();
  await readInNewProcess(storage, agentId);
  damage(storage.directory);
  // A read of one subject alone finds it too.
  expect((await readInNewProcess(storage, agentId, mine[0])).subjects).toEqual([mine[0]]);
  expect(existsSync(note(storage.directory))).toBe(false);
  expect(await readInNewProcess(storage, agentId)).toEqual({
    subjects: mine,
    unreadable: [],
    opened: mine.length,
  });
});

it("reads for one subject no other row of the agent, also when it has none on it", async () => {
  const storage = await filled();
  await readInNewProcess(storage, agentId);
  const lost = agentMemoryItemId(agentId, mine[1]!);
  const kept = () => inRows(storage.directory, "SELECT 1 FROM items WHERE item_id = ?", lost);
  inRows(storage.directory, "DELETE FROM items WHERE item_id = ?", lost);
  expect((await readInNewProcess(storage, agentId, mine[0])).subjects).toEqual([mine[0]]);
  expect((await readInNewProcess(storage, agentId, "mine/none")).subjects).toEqual([]);
  // The other row was not looked at, so its loss is not seen until it is asked for.
  expect(kept()).toEqual([]);
  expect((await readInNewProcess(storage, agentId, mine[1])).subjects).toEqual([mine[1]]);
  expect(kept()).toHaveLength(1);
});

it.each([
  "DELETE FROM versions",
  `UPDATE versions SET content_hash = '${sha256("older")}'`,
  "UPDATE versions SET content_hash = NULL",
  "UPDATE versions SET version = version + 10",
])("gives every version again after %s", async (damage) => {
  const storage = await filled();
  await publish(storage, [{ ...entry(agentId, mine[0]!), text: "A newer text." }]);
  await readInNewProcess(storage, agentId);
  const versions = () =>
    readUnsearchedAgentMemory(new AgentMemoryRowsPlace(storage), agentId)
      .map(({ itemId, version, contentHash }) => [itemId, version, contentHash])
      .filter(([itemId]) => itemId === mineId);
  const before = versions();
  expect(before).toHaveLength(2);
  change(storage.directory, damage);
  expect(versions()).toEqual(before);
});

it("gives one item's version again when only that was changed", async () => {
  const storage = await filled();
  await readInNewProcess(storage, agentId);
  change(storage.directory, "UPDATE items SET version = version + 10");
  const [item] = readAgentMemoryRows(storage, agentId, mineId).filter(
    ({ itemId }) => itemId === mineId,
  );
  expect(item?.version).toBe(readKnowledgeStore(storage).version);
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

it("answers and notes why when the rows cannot be kept, until they are", async () => {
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
  expect(existsSync(rowsFile(storage.directory))).toBe(true);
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
  // A read of one agent takes the texts remembered from the read of all.
  const get = vi.spyOn(storage.artifacts, "get");
  expect(await count(agentId)).toBe(mine.length);
  expect(get).not.toHaveBeenCalled();
  get.mockRestore();
  await publish(storage, [entry(agentId, "mine/new"), entry(other, "theirs/new")]);
  // What one agent's read opened is not taken for the read of all.
  expect(await count(agentId)).toBe(mine.length + 1);
  expect(await count(other)).toBe(theirs.length + 1);
  expect(await count(null)).toBe(all + 2);
});

it("keeps whose a text is, not its item, where the item's ID does not prove it", async () => {
  const storage = await filled();
  // A risen lesson's ID names its level and role, so another agent's text may replace it.
  const itemId = `memory_${"f".repeat(24)}`;
  await publish(storage, [entry(agentId, "mine/risen")], () => itemId);
  await readInNewProcess(storage, agentId);
  const owner = (of: string) =>
    inRows(storage.directory, "SELECT owner FROM items WHERE item_id = ?", of);
  expect(owner(agentMemoryItemId(agentId, mine[0]!))).toEqual([{ owner: agentId }]);
  expect(owner(itemId)).toEqual([{ owner: agentId }]);
  await publish(storage, [entry(other, "theirs/risen")], () => itemId);
  expect((await readInNewProcess(storage, other)).subjects).toContain("theirs/risen");
  // Whose that text is was learned as it was opened, so no other agent's read opens it.
  const read = { subjects: mine, unreadable: [], opened: mine.length };
  expect(await readInNewProcess(storage, agentId)).toEqual(read);
  // A text given to another agent in the file is missed by its own, and the rows are made again.
  await publish(storage, [entry(agentId, "mine/risen")], () => itemId);
  await readInNewProcess(storage, agentId);
  inRows(storage.directory, "UPDATE items SET owner = ? WHERE proven = 0", other);
  expect((await readInNewProcess(storage, agentId)).subjects).toEqual(
    [...mine, "mine/risen"].sort(),
  );
  // So are the versions a recall reads; the other agent's text between is not among them.
  const versions = () =>
    readUnsearchedAgentMemory(new AgentMemoryRowsPlace(storage), agentId).flatMap((row) =>
      row.owner ? [row.version] : [],
    );
  const before = versions();
  inRows(storage.directory, "UPDATE versions SET owner = ? WHERE owner = ?", other, agentId);
  versions();
  await readInNewProcess(storage, agentId);
  expect(versions()).toEqual(before);
  expect(before).toHaveLength(mine.length + 2);
});

it("holds only the items of the store it reads, as after a restore", async () => {
  const before = await filled();
  await readInNewProcess(before, agentId);
  const restored = { ...(await store()), directory: before.directory };
  await publish(restored, [
    entry(agentId, "restored/one"),
    entry(agentId, mine[0]!),
    entry(other, theirs[0]!),
  ]);
  expect(await readInNewProcess(restored, agentId)).toEqual({
    subjects: [mine[0], "restored/one"],
    unreadable: [],
    // Whose the item both stores hold is does not change with the store.
    opened: 2,
  });
  expect(inRows(before.directory, "SELECT count(*) AS items FROM items")).toEqual([{ items: 3 }]);
});

// With a damaged row the file goes and no agent is left to keep; without one, the agents are kept.
it.each([
  ["a damaged row", give(mineId, other)],
  ["only a text", () => undefined],
])("keeps no agent through a restore that %s named", async (_name, damage) => {
  const before = await filled();
  // A risen lesson's ID proves no agent, and the other store holds another agent's text under it.
  const risen = `memory_${"f".repeat(24)}`;
  await publish(before, [entry(agentId, "mine/risen")], () => risen);
  await readInNewProcess(before, agentId);
  damage(before.directory);
  const restored = { ...(await store()), directory: before.directory };
  await publish(restored, [entry(agentId, mine[0]!), entry(other, theirs[0]!)]);
  await publish(restored, [entry(other, "theirs/risen")], () => risen);
  expect((await readInNewProcess(restored, agentId)).subjects).toEqual([mine[0]]);
  expect((await readInNewProcess(restored, other)).subjects).toEqual([theirs[0], "theirs/risen"]);
});

it("answers with the store's rule set when the rows of it are damaged", async () => {
  const storage = await filled();
  const publishRule = async (name: string, text = `The text of ${name}.`) => {
    const bytes = new TextEncoder().encode(text);
    const baseVersion = readKnowledgeStore(storage).version;
    const contentHash = sha256(bytes);
    const itemId = `rule_${sha256(name).slice(7, 31)}`;
    await writeKnowledge(storage, {
      request: {
        requestId: `kwr_${sha256(`write ${baseVersion}`).slice(7, 31)}`,
        origin: "owner",
        baseVersion,
        afterRequestIds: [],
        changes: [{ itemId, kind: "owner_rule", contentHash }],
      },
      contents: new Map([[contentHash, bytes]]),
      writer: "local",
    });
  };
  const same = () =>
    expect(readKnowledgeStoreHead(storage).ruleSetDigest).toBe(
      readKnowledgeStore(storage).ruleSetDigest,
    );
  await publishRule("one");
  same();
  inRows(storage.directory, "UPDATE head SET rule_set_digest = 'sha256:0'");
  same();
  // A lost rule is seen when the digest is next made of the rules.
  inRows(storage.directory, "DELETE FROM rules");
  await publishRule("two");
  same();
  // A rule with a new text is no damage: the rows stay, as a row lost beside them shows.
  inRows(storage.directory, "DELETE FROM items WHERE item_id = ?", mineId);
  await publishRule("two", "Another text.");
  same();
  expect(inRows(storage.directory, "SELECT 1 FROM items WHERE item_id = ?", mineId)).toEqual([]);
});

it("finishes a file whose process was killed before it made the tables", async () => {
  const storage = await filled();
  const replaced = join(storage.directory, "agent-memory", "owners.json");
  mkdirSync(join(storage.directory, "agent-memory"));
  writeFileSync(replaced, "{}");
  writeFileSync(rowsFile(storage.directory), "", { mode: 0o600 });
  expect((await readInNewProcess(storage, agentId)).subjects).toEqual(mine);
  expect(existsSync(replaced)).toBe(false);
  expect(inRows(storage.directory, "PRAGMA journal_mode")).toEqual([{ journal_mode: "wal" }]);
});

it("removes the files that the rows replace", async () => {
  const storage = await filled();
  mkdirSync(join(storage.directory, "agent-memory"));
  const replaced = ["owners.json", "rows-1.sqlite", "rows-1.sqlite-wal", "rows-1.sqlite-shm"].map(
    (name) => join(storage.directory, "agent-memory", name),
  );
  for (const file of replaced) writeFileSync(file, "{}");
  await readInNewProcess(storage, agentId);
  expect(replaced.filter((file) => existsSync(file))).toEqual([]);
  expect(existsSync(rowsFile(storage.directory))).toBe(true);
});

it("reads only the events since the last read, and none of the kept ledger (pli_2dcd4354)", async () => {
  const storage = await filled();
  await readInNewProcess(storage, agentId);
  await publish(storage, [entry(agentId, "mine/three")]);
  const list = vi.spyOn(storage.events, "list");
  expect((await readInNewProcess(storage, agentId)).subjects).toEqual(
    [...mine, "mine/three"].sort(),
  );
  const listed = list.mock.results.map(({ value }) => (value as unknown[]).length);
  list.mockRestore();
  // Each page starts at the event the rows end at, which the reader takes off it.
  expect(listed).toContain(1);
  expect(Math.max(...listed)).toBe(1);
  expect(existsSync(join(storage.directory, "ledger"))).toBe(false);
});

/** What the rows say of `agent` and the store, and what the store's whole ledger says. */
function bothSay(storage: KnowledgeStoreStorage & { directory: string }) {
  const ledger = readKnowledgeStore(storage);
  const memory = [...ledger.history].filter(([itemId]) => itemId.startsWith("memory_"));
  const rows = [agentId, other].map((agent) => ({
    items: readAgentMemoryRows(storage, agent, null),
    versions: readUnsearchedAgentMemory(new AgentMemoryRowsPlace(storage), agent),
  }));
  const distinct = <T>(values: T[]) =>
    [...new Set(values.map((value) => JSON.stringify(value)))].sort();
  return {
    rows: {
      head: readKnowledgeStoreHead(storage),
      items: distinct(
        rows.flatMap(({ items }) =>
          items.map(({ itemId, contentHash, version }) => [itemId, contentHash, version]),
        ),
      ),
      versions: distinct(
        rows.flatMap(({ versions }) =>
          versions.map(({ itemId, version, contentHash }) => [itemId, version, contentHash]),
        ),
      ),
    },
    ledger: {
      head: {
        version: ledger.version,
        ruleSetDigest: ledger.ruleSetDigest,
        authority: ledger.authorities.get(storage.manifest.projectId) ?? "repository",
      },
      items: distinct(
        memory.map(([itemId, history]) => [
          itemId,
          ledger.items.get(itemId)?.contentHash ?? null,
          history.at(-1)!.version,
        ]),
      ),
      versions: distinct(
        memory.flatMap(([itemId, history]) =>
          history.flatMap(({ version, contentHash }) =>
            contentHash === null ? [] : [[itemId, version, contentHash]],
          ),
        ),
      ),
    },
  };
}

it("holds what the ledger does after every kind of write, added on or made at once", async () => {
  const storage = await store();
  const same = () => {
    const { rows, ledger } = bothSay(storage);
    expect(rows).toEqual(ledger);
  };
  same();
  const write = async (
    changes: { itemId: string; kind: "agent_memory" | "owner_rule"; text: string | null }[],
  ) => {
    const baseVersion = readKnowledgeStore(storage).version;
    const contents = new Map(
      changes.flatMap(({ text }) =>
        text === null ? [] : [[sha256(text), new TextEncoder().encode(text)] as const],
      ),
    );
    const decision = await writeKnowledge(storage, {
      request: {
        requestId: `kwr_${sha256(`write ${baseVersion}`).slice(7, 31)}`,
        origin: "owner",
        baseVersion,
        afterRequestIds: [],
        changes: changes.map(({ itemId, kind, text }) => ({
          itemId,
          kind,
          contentHash: text === null ? null : sha256(text),
        })),
      },
      contents,
      writer: "local",
    });
    expect(decision.outcome).toBe("publish");
    same();
  };
  const memory = agentMemoryItemId(agentId, "a/b");
  const rule = `rule_${"1".repeat(24)}`;
  const migrated = (phase: "planned" | "applied" | "restored", repositoryId: string) => {
    const payload = {
      projectId: storage.manifest.projectId,
      repositoryId,
      planId: `kmp_${"2".repeat(24)}`,
      phase,
      itemCount: 1,
      planDigest: sha256("plan"),
      storeVersion: readKnowledgeStore(storage).version,
      occurredAt: new Date().toISOString(),
    };
    recordKnowledgeStoreEvent(storage, "knowledge.migration.recorded", payload, {
      repositoryId,
      phase,
    });
    same();
  };
  await write([{ itemId: memory, kind: "agent_memory", text: "one" }]);
  await write([{ itemId: rule, kind: "owner_rule", text: "a rule" }]);
  migrated("planned", storage.manifest.projectId);
  migrated("applied", storage.manifest.projectId);
  await write([
    { itemId: memory, kind: "agent_memory", text: "two" },
    { itemId: agentMemoryItemId(other, "a/b"), kind: "agent_memory", text: "three" },
  ]);
  await write([{ itemId: memory, kind: "agent_memory", text: null }]);
  await write([{ itemId: rule, kind: "owner_rule", text: null }]);
  migrated("restored", "prj_another_one01");
  await write([{ itemId: memory, kind: "agent_memory", text: "one" }]);
  migrated("restored", storage.manifest.projectId);
  // The ledger ignores a version already published, and a request that already published one.
  const [first] = storage.events.list({ limit: 1, types: ["knowledge.version.published"] });
  const payload = first!.payload as { version: number; requestId: string; itemChanges: object[] };
  const { version } = readKnowledgeStore(storage);
  const itemChanges = payload.itemChanges.map((change) => ({
    ...change,
    contentHash: sha256("ignored"),
  }));
  const requestId = `kwr_${"9".repeat(24)}`;
  for (const repeated of [
    { version, baseVersion: version - 1, requestId },
    { version: version + 1, baseVersion: version, requestId: payload.requestId },
  ]) {
    appendKnowledgeStoreEvent(
      storage,
      "knowledge.version.published",
      { ...payload, ...repeated, itemChanges },
      repeated,
    );
    same();
  }
  expect(readKnowledgeStore(storage).version).toBe(version);
  rmSync(rowsFile(storage.directory));
  same();
});

it("keeps the last change of an item that one version changes twice", async () => {
  const storage = await filled();
  await readInNewProcess(storage, agentId);
  const [first] = storage.events.list({ limit: 1, types: ["knowledge.version.published"] });
  const { version } = readKnowledgeStore(storage);
  const next = {
    version: version + 1,
    baseVersion: version,
    requestId: `kwr_${"9".repeat(24)}`,
  };
  const changed = (text: string) => ({
    itemId: mineId,
    kind: "agent_memory",
    change: "changed",
    contentHash: sha256(text),
  });
  appendKnowledgeStoreEvent(
    storage,
    "knowledge.version.published",
    { ...(first!.payload as object), ...next, itemChanges: [changed("one"), changed("two")] },
    next,
  );
  const last = { version: next.version, contentHash: sha256("two") };
  for (const at of ["added on", "made at once"]) {
    if (at === "made at once") rmSync(rowsFile(storage.directory));
    expect(readAgentMemoryRows(storage, agentId, mineId), at).toContainEqual(
      expect.objectContaining(last),
    );
    expect(
      readUnsearchedAgentMemory(new AgentMemoryRowsPlace(storage), agentId).filter(
        (row) => row.version === next.version,
      ),
      at,
    ).toEqual([expect.objectContaining(last)]);
  }
});

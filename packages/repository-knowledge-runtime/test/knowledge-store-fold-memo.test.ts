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

import { readAgentMemory, recordAgentMemory } from "../src/agent-memory-store.js";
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
    checkoutRules: [],
    now: new Date("2026-12-07T10:00:00.000Z"),
  });

// A read used to fold the whole ledger again after every write, so each write cost the store's
// history and a six-month store spent seconds per lesson (pli_1592bd40). It now folds on from its
// last fold: a read after one write lists that write and the one it ends at, however long the store.
it("folds a read after a write on from its last fold, to the ledger a fresh read folds", async () => {
  const [handle, other] = await twoHandles();
  const { storage, rows } = counted(handle);
  for (let session = 1; session <= 300; session += 1) await acknowledge(storage, session);
  readKnowledgeStore(storage);
  const before = rows();
  await acknowledge(storage, 301);
  const ledger = readKnowledgeStore(storage);
  // acknowledge reads once before it writes, and the read after it lists the new event too.
  expect(rows() - before).toBeLessThanOrEqual(3);
  expect(ledger.acknowledgements.size).toBe(301);
  expect(ledger).toEqual(readKnowledgeStore(other));
});

/** A delivery acknowledgement for `session`, whose event ID its content alone decides. */
const acknowledgement = (storage: ProjectStorage, session: number) =>
  draft(storage, "knowledge.delivery.acknowledged", {
    sessionDigest: `sha256:${session.toString(16).padStart(64, "0")}`,
    agentId: `agt_${"a".repeat(24)}`,
    version: 0,
    ruleSetDigest: `sha256:${"c".repeat(64)}`,
    appliedRuleIds: [],
    occurredAt: "2026-12-07T10:00:00.000Z",
  });

const sessions = (storage: ProjectStorage) =>
  [...readKnowledgeStore(storage).acknowledgements.keys()].map((digest) =>
    Number.parseInt(digest.slice("sha256:".length), 16),
  );

// A read inside a transaction folds its appends. Once rolled back, a later write can append the same
// event, with the same content-derived ID, at the same sequence, after a different one in the lost
// one's place, so the fold's last event has its ID and only the events before it differ (Orin,
// #1392). Its hash chains them, so the read after the write folds from the start again.
it("tells a rolled-back fold from writes that reappend its last event at its sequence", async () => {
  const [storage, other] = await twoHandles();
  await acknowledge(storage, 1);
  readKnowledgeStore(storage);
  let lostAt = 0;
  expect(() =>
    storage.events.transact((transaction) => {
      transaction.append(acknowledgement(storage, 0xa));
      lostAt = transaction.append(acknowledgement(storage, 0xb)).event.seq;
      expect(sessions(storage)).toEqual([1, 0xa, 0xb]);
      throw new Error("rolled back");
    }),
  ).toThrow("rolled back");
  other.events.transact((transaction) => {
    transaction.append(acknowledgement(other, 0xc));
    transaction.append(acknowledgement(other, 0xb));
  });
  expect(storage.events.get(acknowledgement(other, 0xb).eventId)?.seq).toBe(lostAt);
  expect(sessions(storage)).toEqual([1, 0xc, 0xb]);
  await acknowledge(other, 9);
  expect(sessions(storage)).toEqual([1, 0xc, 0xb, 9]);
  expect(readKnowledgeStore(storage)).toEqual(readKnowledgeStore(other));
});

// The first page of a read on starts at the event the fold ends at, which is not new. A reader 500
// events behind gets a full page of 499 new ones, and must still read the next page.
it("reads on past a full first page when 500 events came since its fold", async () => {
  const [storage, other] = await twoHandles();
  await acknowledge(storage, 1);
  expect(sessions(storage)).toEqual([1]);
  other.events.transact((transaction) => {
    for (let session = 2; session <= 501; session += 1)
      transaction.append(acknowledgement(other, session));
  });
  expect(sessions(storage)).toHaveLength(501);
  expect(readKnowledgeStore(storage)).toEqual(readKnowledgeStore(other));
});

// A store with another history holds no event with the hash the fold ends at, even where it holds
// one with that sequence, and the read starts over.
it("folds from the start again when the event its last fold ends at is no longer the store's", async () => {
  const [first] = await twoHandles();
  const [second] = await twoHandles();
  await acknowledge(first, 1);
  await acknowledge(first, 2);
  await acknowledge(second, 1);
  await acknowledge(second, 3);
  await acknowledge(second, 4);
  let events = first.events;
  const storage = {
    ...first,
    get events() {
      return events;
    },
  } as ProjectStorage;
  expect(sessions(storage)).toEqual([1, 2]);
  events = second.events;
  expect(sessions(storage)).toEqual([1, 3, 4]);
  expect(readKnowledgeStore(storage)).toEqual(readKnowledgeStore(second));
});

// Readers of one store share its parsed memory entries (pli_1592bd40): each is read from disk once,
// handed out frozen so no reader changes another's, and dropped once the store no longer names it.
it("reads each memory entry once per store, shares it frozen, and keeps only what the store names", async () => {
  const [handle] = await twoHandles();
  let reads = 0;
  const artifacts = new Proxy(handle.artifacts, {
    get(target, property) {
      if (property === "get")
        return (uri: string) => {
          reads += 1;
          return target.get(uri);
        };
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === "function" ? (value as () => unknown).bind(target) : value;
    },
  });
  const storage = { ...handle, artifacts };
  const record = (text: string) =>
    recordAgentMemory(storage, {
      entry: { ...entry("merge/style"), text },
      checkEvidence: async () => ({ verdict: "verified" }),
    });
  const read = async () => {
    const before = reads;
    const { entries } = await readAgentMemory(storage, null);
    expect(entries).toHaveLength(1);
    return { entry: entries[0]!.entry, reads: reads - before };
  };
  await record("Merge in order.");
  const first = await read();
  expect(first.reads).toBe(1);
  expect(Object.isFrozen(first.entry)).toBe(true);
  expect(Object.isFrozen(first.entry.scope.actions)).toBe(true);
  const again = await read();
  expect(again).toEqual({ entry: first.entry, reads: 0 });
  expect(again.entry).toBe(first.entry);
  await record("Merge the oldest first.");
  expect((await read()).reads).toBe(1);
  // The first text returns under its old hash, which the store stopped naming, so it is read again.
  await record("Merge in order.");
  const back = await read();
  expect(back.reads).toBe(1);
  expect(back.entry).not.toBe(first.entry);
  expect(back.entry).toEqual(first.entry);
});

// A tool hook that finds nothing new lists no history again (pli_34cf6939): the read stands while
// the ledger does, a caller's changes to its list reach no other reader, and a write is seen.
it("keeps the whole read while the ledger stands, and reads on after a write", async () => {
  const [storage] = await twoHandles();
  const record = (subject: string) =>
    recordAgentMemory(storage, {
      entry: entry(subject),
      checkEvidence: async () => ({ verdict: "verified" }),
    });
  const subjects = async (agentId: string | null) =>
    (await readAgentMemory(storage, agentId)).entries.map((stored) => stored.entry.subject);
  await record("merge/style");
  const first = (await readAgentMemory(storage, null)).entries;
  const again = (await readAgentMemory(storage, null)).entries;
  expect(again[0]).toBe(first[0]);
  again.length = 0;
  expect(await subjects(null)).toEqual(["merge/style"]);
  expect(await subjects(`agt_${"b".repeat(24)}`)).toEqual([]);
  await record("merge/order");
  expect(await subjects(null)).toEqual(["merge/order", "merge/style"]);
  expect(await subjects(`agt_${"a".repeat(24)}`)).toEqual(["merge/order", "merge/style"]);
});

// A read that failed for one entry is not kept, so an entry that can be read again comes back
// without a write to the store, and until then every read names it.
it("tries an unreadable entry again on the next read", async () => {
  const [handle] = await twoHandles();
  let broken = false;
  const artifacts = new Proxy(handle.artifacts, {
    get(target, property) {
      if (property === "get")
        return (uri: string) =>
          broken ? Promise.reject(new Error("cannot read")) : target.get(uri);
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === "function" ? (value as () => unknown).bind(target) : value;
    },
  });
  const storage = { ...handle, artifacts };
  const { itemId } = await recordAgentMemory(storage, {
    entry: entry("merge/style"),
    checkEvidence: async () => ({ verdict: "verified" }),
  });
  broken = true;
  for (const _ of [1, 2])
    expect(await readAgentMemory(storage, null)).toEqual({ entries: [], unreadable: [itemId] });
  broken = false;
  const read = await readAgentMemory(storage, null);
  expect(read.unreadable).toEqual([]);
  expect(read.entries).toHaveLength(1);
});

/** `storage` with a count of the content reads its artifacts serve. */
function countedReads(storage: ProjectStorage): { storage: ProjectStorage; reads: () => number } {
  let reads = 0;
  const artifacts = new Proxy(storage.artifacts, {
    get(target, property) {
      if (property === "get")
        return (uri: string) => {
          reads += 1;
          return target.get(uri);
        };
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === "function" ? (value as () => unknown).bind(target) : value;
    },
  });
  return { storage: { ...storage, artifacts }, reads: () => reads };
}

// The context server opens the store for every hook it serves. A memo kept per open went with each
// request, so every hook read and verified the store's whole history again (pli_95283bb6). The next
// open of the same directory now reads only the event the last fold ends at, and no entry again.
it("keeps a store's fold and entries across its opens of one directory", async () => {
  const [handle, other] = await twoHandles();
  const directory = resolve(roots.at(-1)!, "store");
  for (let session = 1; session <= 300; session += 1) await acknowledge(handle, session);
  await recordAgentMemory(handle, {
    entry: entry("merge/style"),
    checkEvidence: async () => ({ verdict: "verified" }),
  });
  const first = { ...handle, directory };
  const ledger = readKnowledgeStore(first);
  expect((await readAgentMemory(first, null)).entries).toHaveLength(1);

  const listed = counted({ ...other, directory } as ProjectStorage);
  const read = countedReads(listed.storage);
  const next = { ...read.storage, directory };
  expect(readKnowledgeStore(next)).toBe(ledger);
  expect(listed.rows()).toBe(1);
  expect((await readAgentMemory(next, null)).entries).toHaveLength(1);
  expect(read.reads()).toBe(0);
});

// One directory can hold another store later, as a store restored from a backup or made again. Its
// history differs, so the event the kept fold ends at is not its own, and the read starts over.
it("folds from the start again when a directory's store holds another history", async () => {
  const [first] = await twoHandles();
  const [second] = await twoHandles();
  const directory = resolve(roots.at(-1)!, "store");
  await acknowledge(first, 1);
  await acknowledge(first, 2);
  await acknowledge(second, 1);
  await acknowledge(second, 3);
  await acknowledge(second, 4);
  expect(sessions({ ...first, directory } as ProjectStorage)).toEqual([1, 2]);
  expect(sessions({ ...second, directory } as ProjectStorage)).toEqual([1, 3, 4]);
  expect(readKnowledgeStore({ ...second, directory } as ProjectStorage)).toEqual(
    readKnowledgeStore(second),
  );
});

// The store a directory holds later can also be shorter than the kept fold, as one restored from an
// older backup or made again: it holds no event at the fold's sequence at all, and the read starts
// over instead of comparing the hash of an event that does not exist (Orin, #1425).
it("folds from the start again when a directory's store is shorter than its kept fold", async () => {
  const [longer] = await twoHandles();
  const [shorter] = await twoHandles();
  const directory = resolve(roots.at(-1)!, "store");
  for (const session of [1, 2, 3]) await acknowledge(longer, session);
  await acknowledge(shorter, 7);
  expect(sessions({ ...longer, directory } as ProjectStorage)).toEqual([1, 2, 3]);
  expect(sessions({ ...shorter, directory } as ProjectStorage)).toEqual([7]);
  expect(readKnowledgeStore({ ...shorter, directory } as ProjectStorage)).toEqual(
    readKnowledgeStore(shorter),
  );
});

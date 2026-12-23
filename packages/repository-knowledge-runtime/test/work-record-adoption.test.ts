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
  pendingWorkCalls,
  type AdoptionDirectory,
  type AgentMemoryEntry,
  type OldOwedAnswer,
  type WorkAgent,
} from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it } from "vitest";

import { readPlanLedger } from "../src/plan-ledger-store.js";
import {
  moveOldRecords,
  oldOwedAnswers,
  oldRecordsMovedBefore,
  readOldCommitments,
  type OldSource,
} from "../src/work-record-adoption.js";
import { recordAgentMemory } from "../src/agent-memory-store.js";
import { readWorkLedger } from "../src/work-record-store.js";

const roots: string[] = [];
const opened: ProjectStorage[] = [];
afterEach(async () => {
  await Promise.all(opened.splice(0).map((storage) => storage.close()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const now = "2026-12-02T12:00:00.000Z";
const room = `wsp_${"1".repeat(24)}`;
const id = (letter: string) => `agt_${letter.repeat(24)}`;
const [lead, worker, other] = [id("a"), id("b"), id("c")];
const party = (agentId: string): WorkAgent => ({ kind: "agent", agentId, workspaceId: room });
const directory: AdoptionDirectory = {
  agentOfSession: () => null,
  leadOf: () => party(lead),
  fallbackLead: party(lead),
  nameOf: (agentId) => agentId,
};

async function open(root: string, writableEventSchemaVersion: 21 | 22): Promise<ProjectStorage> {
  const paths = resolveProjectPaths(root);
  const manifest = await loadProjectManifest(root);
  const events = await SQLiteEventStore.open({
    path: paths.eventDatabase,
    projectId: manifest.projectId,
    writableEventSchemaVersion,
  });
  const storage: ProjectStorage = {
    manifest,
    paths,
    writableEventSchemaVersion,
    events,
    artifacts: await FileSystemCas.open(paths.cas),
    close: async () => events.close(),
  };
  opened.push(storage);
  return storage;
}

/** A project whose old commitments were written by the release before work records. */
async function project(commitments: Partial<AgentMemoryEntry>[] = []) {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-work-adoption-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_work_adoption1" }));
  const before = await open(root, 21);
  for (const fields of commitments) await commit(before, fields);
  return { root, before, storage: await open(root, 22) };
}

async function commit(storage: ProjectStorage, fields: Partial<AgentMemoryEntry>) {
  await recordAgentMemory(storage, {
    entry: {
      schemaVersion: 1,
      agentId: worker,
      workspaceId: room,
      subject: "release/notes",
      kind: "commitment",
      text: "Write the release notes.",
      scope: { paths: [], actions: [] },
      source: { origin: "agent_record", sessionDigest: null, workDigest: null, evidence: [] },
      anchors: [],
      closesOn: [],
      waitsOn: null,
      level: "agent",
      recordedAt: "2026-12-01T00:00:00.000Z",
      ...fields,
    },
    checkEvidence: async () => ({ verdict: "verified" }),
  });
}

const owed: OldOwedAnswer = {
  workspaceId: room,
  agentId: worker,
  waiting: other,
  atMs: Date.parse("2026-12-01T01:00:00.000Z"),
};
const guess: Partial<AgentMemoryEntry> = {
  subject: "guessed",
  source: { origin: "turn_capture", sessionDigest: null, workDigest: null, evidence: [] },
};
const reading =
  (storage: ProjectStorage, owedAnswers: readonly OldOwedAnswer[] = [owed]) =>
  async (): Promise<OldSource[]> => [
    await readOldCommitments(storage),
    oldOwedAnswers(owedAnswers),
  ];
const events = (storage: ProjectStorage) => storage.events.list({ limit: 1_000 }).length;

describe("moving the old records of a project (ADR-0700)", () => {
  it("makes no second record when a later start no longer knows a hand-over", async () => {
    const session = `sha256:${"e".repeat(64)}`;
    const handed: Partial<AgentMemoryEntry> = {
      agentId: other,
      recordedAt: "2026-12-01T09:00:00.000Z",
      source: { origin: "agent_record", sessionDigest: session, workDigest: null, evidence: [] },
    };
    const { storage } = await project([{}, handed]);
    const knows = { ...directory, agentOfSession: () => worker };
    await moveOldRecords(storage, { read: reading(storage, []), directory: knows, now });
    expect(readWorkLedger(storage).records.size).toBe(1);
    await moveOldRecords(storage, { read: reading(storage, []), directory, now });
    expect(readWorkLedger(storage).records.size).toBe(1);
  });

  it("moves every old record in one write, calls nobody, and leaves the old ones", async () => {
    const { storage } = await project([{}, guess]);
    const before = await readOldCommitments(storage);
    const moved = await moveOldRecords(storage, { read: reading(storage), directory, now });
    expect(moved).toEqual({
      read: { commitments: 1, guesses: 1, owedAnswers: 1, unreadable: 0 },
      written: { commitments: 1, guesses: 1, owedAnswers: 1, unreadable: 0 },
    });
    const ledger = readWorkLedger(storage);
    expect([...ledger.records.values()].map(({ title }) => title).sort()).toEqual([
      `Answer ${other}`,
      "Write the release notes.",
    ]);
    expect(pendingWorkCalls(ledger, now)).toEqual([]);
    expect([...readPlanLedger(storage).items.values()].map(({ title }) => title)).toContain(
      "Guessed by AI, never promised: Write the release notes.",
    );
    expect(await readOldCommitments(storage)).toEqual(before);
  });

  it("changes nothing the second time, also for a record that has ended since", async () => {
    const { storage } = await project([{}, guess]);
    const input = { read: reading(storage), directory, now };
    await moveOldRecords(storage, input);
    const count = events(storage);
    const again = await moveOldRecords(storage, { ...input, now: "2026-12-03T00:00:00.000Z" });
    expect(again.written).toEqual({ commitments: 0, guesses: 0, owedAnswers: 0, unreadable: 0 });
    expect(events(storage)).toBe(count);
  });

  it("reads no ledger and takes no lock when every source has moved, and still moves a new one", async () => {
    const { storage, before } = await project([{}]);
    expect(oldRecordsMovedBefore(storage, [])).toBe(false);
    await moveOldRecords(storage, { read: reading(storage), directory, now });
    const moved = await reading(storage)();
    expect(oldRecordsMovedBefore(storage, moved)).toBe(true);
    const unread = oldOwedAnswers([], [{ id: "unread", workspaceId: null }]);
    expect(oldRecordsMovedBefore(storage, [...moved, unread])).toBe(false);
    const used: string[] = [];
    const watched: ProjectStorage = {
      ...storage,
      events: new Proxy(storage.events, {
        get(target, name) {
          const value = Reflect.get(target, name) as unknown;
          if (typeof value !== "function") return value;
          return (...input: unknown[]) => {
            const types = (input[0] as { types?: readonly string[] } | undefined)?.types;
            used.push(types === undefined ? String(name) : `${String(name)} ${types.join()}`);
            return Reflect.apply(value, target, input) as unknown;
          };
        },
      }),
    };
    let reads = 0;
    const read = async () => ((reads += 1), reading(storage)());
    const none = { commitments: 0, guesses: 0, owedAnswers: 0, unreadable: 0 };
    expect(await moveOldRecords(watched, { read, directory, now })).toEqual({
      read: none,
      written: none,
    });
    expect({ reads, used }).toEqual({ reads: 1, used: ["list plan.work.adopted"] });
    await commit(before, { subject: "late", text: "Came late." });
    const late = await moveOldRecords(watched, { read, directory, now });
    expect(late.written.commitments).toBe(1);
  });

  it("keeps a moved guess when its source changes and moves again", async () => {
    const { storage, before } = await project([guess]);
    const input = { read: reading(storage, []), directory, now };
    await moveOldRecords(storage, input);
    const [guessed] = readPlanLedger(storage).items.keys();
    await commit(before, { text: "Write the upgrade notes." });
    const again = await moveOldRecords(storage, input);
    expect(again.written).toEqual({ commitments: 1, guesses: 0, owedAnswers: 0, unreadable: 0 });
    const captures = storage.events
      .list({ types: ["plan.item.captured"] })
      .filter(({ payload }) => (payload as { itemId: string }).itemId === guessed);
    expect(captures).toHaveLength(1);
  });

  it("adds what was written while it moved, and says when it never came to rest", async () => {
    const { storage, before } = await project([{}]);
    let reads = 0;
    const late = async () => {
      reads += 1;
      if (reads === 2) await commit(before, { subject: "late", text: "Came late." });
      return reading(storage)();
    };
    const moved = await moveOldRecords(storage, { read: late, directory, now });
    expect(moved.written.commitments).toBe(2);
    expect([...readWorkLedger(storage).records.values()].map(({ title }) => title)).toContain(
      "Came late.",
    );

    let more = 0;
    await expect(
      moveOldRecords(storage, {
        read: async () => {
          more += 1;
          await commit(before, { subject: `more/${more}`, text: `More ${more}.` });
          return reading(storage)();
        },
        directory,
        now,
      }),
    ).rejects.toMatchObject({ code: "work_adoption_sources_moved" });
    // The next start moves what was left.
    const rest = await moveOldRecords(storage, { read: reading(storage), directory, now });
    expect(rest.written.commitments).toBeGreaterThan(0);
    expect(readWorkLedger(storage).records.size).toBe(rest.read.commitments + 1);
  });

  it("writes nothing when a write fails in the middle, and all of it the next time", async () => {
    const { storage } = await project([{}, guess]);
    const transact = storage.events.transact.bind(storage.events);
    const count = events(storage);
    for (let stop = 1; stop <= 6; stop += 1) {
      const failing = new Proxy(storage.events, {
        get(target, name) {
          const value = Reflect.get(target, name) as unknown;
          if (name !== "transact")
            return typeof value === "function" ? (value.bind(target) as unknown) : value;
          return (work: (transaction: { append: (draft: never) => unknown }) => unknown) =>
            transact((transaction) => {
              let appended = 0;
              return work({
                ...transaction,
                append: (draft: never) => {
                  appended += 1;
                  if (appended === stop) throw new Error("killed here");
                  return transaction.append(draft);
                },
              } as never);
            });
        },
      });
      await expect(
        moveOldRecords({ ...storage, events: failing }, { read: reading(storage), directory, now }),
      ).rejects.toThrow("killed here");
      expect(events(storage)).toBe(count);
    }
    expect(
      (await moveOldRecords(storage, { read: reading(storage), directory, now })).written,
    ).toEqual({ commitments: 1, guesses: 1, owedAnswers: 1, unreadable: 0 });
  });

  it("writes nothing when an old record would be written twice", async () => {
    const { storage } = await project();
    const count = events(storage);
    await expect(
      moveOldRecords(storage, { read: reading(storage, [owed, owed]), directory, now }),
    ).rejects.toMatchObject({ code: "work_adoption_mismatch" });
    expect(events(storage)).toBe(count);
  });

  it("refuses before the repository writes work records", async () => {
    const { before } = await project([{}]);
    await expect(
      moveOldRecords(before, { read: reading(before), directory, now }),
    ).rejects.toMatchObject({ code: "work_inactive" });
  });
});

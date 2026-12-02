import { createHash } from "node:crypto";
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
  serializeAgentMemoryEntry,
  type AgentMemoryEntry,
} from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it } from "vitest";

import {
  AgentMemoryError,
  readAgentMemory,
  recordAgentMemory,
  type AgentMemoryEvidenceCheck,
} from "../src/agent-memory-store.js";
import { KnowledgeStoreError, readKnowledgeStore, writeKnowledge } from "../src/knowledge-store.js";

// ADR-0693: an agent's memory is one `agent_memory` item per agent and subject, written at 21.

const roots: string[] = [];
const opened: { close(): unknown }[] = [];
afterEach(async () => {
  await Promise.all(opened.splice(0).map((handle) => handle.close()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const agentId = `agt_${"a".repeat(24)}`;
const other = `agt_${"b".repeat(24)}`;
const verified: AgentMemoryEvidenceCheck = async () => ({ verdict: "verified" });

async function project(writer: 20 | 21 | 22 = 21): Promise<ProjectStorage> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-agent-memory-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_agent_memory01" }));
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

function entry(overrides: Partial<AgentMemoryEntry> = {}): AgentMemoryEntry {
  return {
    schemaVersion: 1,
    agentId,
    workspaceId: null,
    subject: "knowledge-store/schema-21",
    kind: "commitment",
    text: "Open the schema 21 pull request and ask Orin to review it.",
    scope: { paths: [], actions: [] },
    source: { origin: "agent_record", sessionDigest: null, workDigest: null, evidence: [] },
    anchors: [],
    closesOn: [{ kind: "pull_request", repository: "kimjh96/lervo", number: 888 }],
    level: "agent",
    recordedAt: "2026-12-01T10:00:00.000Z",
    ...overrides,
  };
}

const result = (text: string) =>
  entry({
    kind: "result",
    text,
    closesOn: [],
    source: {
      origin: "agent_record",
      sessionDigest: null,
      workDigest: null,
      evidence: [{ kind: "commit", sha: "a".repeat(40) }],
    },
    recordedAt: "2026-12-01T11:00:00.000Z",
  });

describe("agent memory in the knowledge store (ADR-0693)", () => {
  it("merges a later entry on the same subject into one item, as a new version", async () => {
    const storage = await project();
    const first = await recordAgentMemory(storage, { entry: entry(), checkEvidence: verified });
    expect(first).toMatchObject({ outcome: "recorded", version: 1 });
    // A result on the subject closes the commitment: the same item, a new version.
    const second = await recordAgentMemory(storage, {
      entry: result("Opened #888 with schema 21 and its reader test."),
      checkEvidence: verified,
    });
    expect(second).toMatchObject({ outcome: "recorded", itemId: first.itemId, version: 2 });
    const ledger = readKnowledgeStore(storage);
    expect([...ledger.items.values()].filter((item) => item.kind === "agent_memory")).toHaveLength(
      1,
    );
    expect(ledger.history.get(first.itemId)?.map((change) => change.version)).toEqual([1, 2]);
    const stored = await readAgentMemory(storage, agentId);
    expect(stored.entries).toHaveLength(1);
    expect(stored.entries[0]).toMatchObject({ version: 2, entry: { kind: "result" } });
    // Every store event goes out at 21 once the writer selects it.
    const versions = storage.events
      .list({ afterSeq: 0, limit: 50 })
      .filter((event) => event.type.startsWith("knowledge."))
      .map((event) => event.schemaVersion);
    expect(new Set(versions)).toEqual(new Set([21]));
  });

  it("never lets a decision or correction silently end an open commitment", async () => {
    const storage = await project();
    await recordAgentMemory(storage, { entry: entry(), checkEvidence: verified });
    for (const kind of ["decision", "feedback"] as const)
      await expect(
        recordAgentMemory(storage, {
          entry: entry({ kind, closesOn: [], text: "Review needs the caller check." }),
          checkEvidence: verified,
        }),
      ).rejects.toMatchObject({ code: "agent_memory_commitment_open" });
    // A newer commitment replaces it, and its result closes it.
    await recordAgentMemory(storage, {
      entry: entry({ text: "Open it after the caller check lands." }),
      checkEvidence: verified,
    });
    await recordAgentMemory(storage, { entry: result("Opened #888."), checkEvidence: verified });
    expect((await readAgentMemory(storage, agentId)).entries[0]?.entry.kind).toBe("result");
  });

  it("ends an open commitment by a hand-off only once the receiver holds the same one", async () => {
    const storage = await project();
    const receiver = `agt_${"f".repeat(24)}`;
    const handedAt = "2026-12-01T11:00:00.000Z";
    await recordAgentMemory(storage, { entry: entry(), checkEvidence: verified });
    const handed = entry({
      kind: "decision",
      closesOn: [],
      text: `Handed to ${receiver}.`,
      recordedAt: handedAt,
    });
    const hand = (decision: AgentMemoryEntry, receiverId = receiver) =>
      recordAgentMemory(storage, {
        entry: decision,
        checkEvidence: verified,
        handoff: { receiverId },
      });
    // Without the option it stays the open-commitment refusal.
    await expect(
      recordAgentMemory(storage, { entry: handed, checkEvidence: verified }),
    ).rejects.toMatchObject({ code: "agent_memory_commitment_open" });
    // The receiver holds nothing yet, and a hand-off to oneself is no hand-off.
    await expect(hand(handed)).rejects.toMatchObject({ code: "agent_memory_handoff_unmatched" });
    await expect(hand(handed, agentId)).rejects.toMatchObject({
      code: "agent_memory_handoff_unmatched",
    });
    // A receiver commitment that differs, or was recorded at another time, is not the hand-off.
    // Each differs from the one before, so each is a new version of the receiver's item.
    for (const differs of [
      { recordedAt: "2026-12-01T11:00:01.000Z" },
      { text: "Something else." },
      { closesOn: [] },
      // From commitment waits on, what it waits on must match too.
      {
        waitsOn: {
          event: "room_answered" as const,
          anchor: null,
          fromAgentId: `agt_${"9".repeat(24)}`,
          conversationId: null,
          since: handedAt,
        },
      },
    ]) {
      await recordAgentMemory(storage, {
        entry: entry({ agentId: receiver, recordedAt: handedAt, ...differs }),
        checkEvidence: verified,
      });
      await expect(hand(handed)).rejects.toMatchObject({ code: "agent_memory_handoff_unmatched" });
    }
    await recordAgentMemory(storage, {
      entry: entry({ agentId: receiver, recordedAt: handedAt }),
      checkEvidence: verified,
    });
    // A correction never ends it, even naming a receiver that holds it.
    await expect(hand({ ...handed, kind: "feedback" })).rejects.toMatchObject({
      code: "agent_memory_handoff_unmatched",
    });
    expect(await hand(handed)).toMatchObject({ outcome: "recorded" });
    expect((await readAgentMemory(storage, agentId)).entries[0]?.entry.kind).toBe("decision");
    expect((await readAgentMemory(storage, receiver)).entries[0]?.entry.kind).toBe("commitment");
  });

  it("refuses a hand-off once the receiver's commitment already closed", async () => {
    const storage = await project();
    const receiver = `agt_${"f".repeat(24)}`;
    const handedAt = "2026-12-01T11:00:00.000Z";
    await recordAgentMemory(storage, { entry: entry(), checkEvidence: verified });
    await recordAgentMemory(storage, {
      entry: entry({ agentId: receiver, recordedAt: handedAt }),
      checkEvidence: verified,
    });
    await recordAgentMemory(storage, {
      entry: { ...result("Opened #888."), agentId: receiver, recordedAt: handedAt },
      checkEvidence: verified,
    });
    await expect(
      recordAgentMemory(storage, {
        entry: entry({ kind: "decision", closesOn: [], text: "Handed.", recordedAt: handedAt }),
        checkEvidence: verified,
        handoff: { receiverId: receiver },
      }),
    ).rejects.toMatchObject({ code: "agent_memory_handoff_unmatched" });
    // The giver gets out by its own result, or a new commitment.
    expect(
      await recordAgentMemory(storage, { entry: result("Opened #888."), checkEvidence: verified }),
    ).toMatchObject({ outcome: "recorded" });
  });

  it("changes nothing for a repeat, and reads only the asking agent's entries", async () => {
    const storage = await project();
    await recordAgentMemory(storage, { entry: entry(), checkEvidence: verified });
    const again = await recordAgentMemory(storage, {
      entry: entry({ recordedAt: "2026-12-01T12:00:00.000Z" }),
      checkEvidence: verified,
    });
    expect(again).toMatchObject({ outcome: "unchanged", version: 1 });
    await recordAgentMemory(storage, { entry: entry({ agentId: other }), checkEvidence: verified });
    expect((await readAgentMemory(storage, agentId)).entries).toHaveLength(1);
    expect((await readAgentMemory(storage, other)).entries).toHaveLength(1);
    expect(readKnowledgeStore(storage).version).toBe(2);
  });

  it("refuses a result without evidence that shows it, and writes nothing", async () => {
    const storage = await project();
    await expect(
      recordAgentMemory(storage, {
        entry: entry({ kind: "result", closesOn: [] }),
        checkEvidence: verified,
      }),
    ).rejects.toMatchObject({ code: "agent_memory_invalid" });
    await expect(
      recordAgentMemory(storage, {
        entry: result("Merged #888."),
        checkEvidence: async () => ({ verdict: "missing" }),
      }),
    ).rejects.toMatchObject({ code: "agent_memory_evidence_missing" });
    expect(readKnowledgeStore(storage).version).toBe(0);
  });

  // ADR-0700: a pull request proves nothing, and an old entry that names one is kept as it is.
  it("takes no pull request as what shows a result, and keeps an old one through a rewrite", async () => {
    const storage = await project();
    const pull = { kind: "pull_request", repository: "kimjh96/lervo", number: 888 } as const;
    const asked: string[] = [];
    const checkEvidence: AgentMemoryEvidenceCheck = async (evidence) => {
      asked.push(evidence.kind);
      return { verdict: "verified" };
    };
    const shown = (evidence: AgentMemoryEntry["source"]["evidence"], text = "Opened it.") => {
      const base = result(text);
      return { ...base, source: { ...base.source, evidence } };
    };
    await expect(
      recordAgentMemory(storage, { entry: shown([pull]), checkEvidence }),
    ).rejects.toMatchObject({ code: "agent_memory_evidence_missing" });
    expect((await readAgentMemory(storage, agentId)).entries).toEqual([]);
    // Beside a commit it is kept as text, and only the commit is checked.
    const commit = { kind: "commit", sha: "a".repeat(40) } as const;
    await recordAgentMemory(storage, { entry: shown([commit, pull]), checkEvidence });
    expect(asked).toEqual(["commit"]);
    expect((await readAgentMemory(storage, agentId)).entries[0]?.entry.source.evidence).toEqual([
      commit,
      pull,
    ]);
    // An entry 0.80.0 recorded on a pull request alone still reads, and a rewrite keeps it.
    const old = { ...shown([pull]), subject: "old/result" };
    const bytes = serializeAgentMemoryEntry(old);
    const contentHash = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
    const itemId = agentMemoryItemId(agentId, old.subject);
    const { version } = readKnowledgeStore(storage);
    await writeKnowledge(storage, {
      request: {
        requestId: `kwr_${"1".repeat(24)}`,
        origin: "lervo",
        baseVersion: version,
        afterRequestIds: [],
        changes: [{ itemId, kind: "agent_memory", contentHash }],
      },
      contents: new Map([[contentHash, bytes]]),
      writer: "local",
      now: new Date(old.recordedAt),
    });
    const rewritten = { ...old, text: "Opened and merged." };
    expect(await recordAgentMemory(storage, { entry: rewritten, checkEvidence })).toMatchObject({
      outcome: "recorded",
    });
    expect(asked).toEqual(["commit"]);
  });

  it("never records an entry whose evidence check could not finish", async () => {
    const storage = await project();
    const refused = recordAgentMemory(storage, {
      entry: result("Merged #888."),
      checkEvidence: async () => ({ verdict: "unverified", reason: "network" }),
    });
    await expect(refused).rejects.toBeInstanceOf(AgentMemoryError);
    await expect(refused).rejects.toMatchObject({
      code: "agent_memory_evidence_unverified",
      message: expect.stringContaining("network"),
    });
    expect(readKnowledgeStore(storage).version).toBe(0);
  });

  it("takes no new commitment once work records are written, and keeps the old one", async () => {
    const before = await project();
    await recordAgentMemory(before, { entry: entry(), checkEvidence: verified });
    const storage: ProjectStorage = { ...before, writableEventSchemaVersion: 22 };
    for (const refused of [
      entry({ subject: "another" }),
      entry({ text: "The same subject, promised again." }),
    ])
      await expect(
        recordAgentMemory(storage, { entry: refused, checkEvidence: verified }),
      ).rejects.toMatchObject({ code: "agent_memory_commitment_retired" });
    expect((await readAgentMemory(storage, agentId)).entries[0]?.entry.text).toBe(entry().text);
    // What the agent says it finished is still its word, and a memory of its own.
    expect(
      await recordAgentMemory(storage, { entry: result("Done."), checkEvidence: verified }),
    ).toMatchObject({ outcome: "recorded" });
  });

  it("writes no memory before the repository's writer selects schema 21", async () => {
    const storage = await project(20);
    await expect(
      recordAgentMemory(storage, { entry: entry(), checkEvidence: verified }),
    ).rejects.toBeInstanceOf(KnowledgeStoreError);
    expect(readKnowledgeStore(storage).version).toBe(0);
  });
});

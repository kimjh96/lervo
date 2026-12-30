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
  sha256,
  type AgentMemoryEntry,
  type KnowledgeStoreLedger,
} from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it, vi } from "vitest";

import { RECALL_REPLACED_LIMIT, recallAgentMemory } from "../src/agent-memory-recall.js";
import { recordAgentMemory } from "../src/agent-memory-store.js";
import {
  readKnowledgeStore,
  readKnowledgeStoreAtPlace,
  writeKnowledge,
} from "../src/knowledge-store.js";

// A test gives the ledger a history longer than it could write in good time.
vi.mock("../src/knowledge-store.js", async (original) => {
  const actual = await original<typeof import("../src/knowledge-store.js")>();
  return {
    ...actual,
    readKnowledgeStoreAtPlace: vi.fn(actual.readKnowledgeStoreAtPlace),
  };
});

const roots: string[] = [];
const opened: { close(): unknown }[] = [];
afterEach(async () => {
  vi.mocked(readKnowledgeStoreAtPlace).mockReset();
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

/** `storage` as a new process opens it, whose ledger is the store's with `changes`. */
function withLedger(storage: ProjectStorage, changes: Partial<KnowledgeStoreLedger>) {
  const place = readKnowledgeStoreAtPlace(storage);
  vi.mocked(readKnowledgeStoreAtPlace).mockReturnValueOnce({
    ...place,
    ledger: { ...place.ledger, ...changes },
  });
  return { ...storage };
}

const verified = async () => ({ verdict: "verified" as const });

describe("recall of an agent's own memory (ADR-0693)", () => {
  it("finds current and replaced entries by subject and text, for the asking agent only", async () => {
    const storage = await project();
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
    expect(found.results.map((item) => [item.entry.text, item.current])).toEqual([
      ["Parsers return strings now.", true],
      ["Parsers return numbers.", false],
    ]);
    expect(
      (
        await recallAgentMemory(storage, {
          agentId,
          query: "parsers",
          conversationId: `wsp_${"d".repeat(24)}`,
          limit: 5,
        })
      ).results,
    ).toEqual([]);
    expect(
      await recallAgentMemory(storage, { agentId, query: "", conversationId: null, limit: 5 }),
    ).toEqual({ results: [], unreadable: 0, unowned: 0, unsearched: 0 });
  });

  it("finds a path by its parts and a word before a full stop, and a whole path alone", async () => {
    const storage = await project();
    const keep = (subject: string, text: string) =>
      recordAgentMemory(storage, { entry: entry({ subject, text }), checkEvidence: verified });
    await keep("apps/layout", "Keep one command per module under apps.");
    await keep("apps/style", "Name each file after apps/cli/src/style.ts.");
    const recall = async (query: string) =>
      (
        await recallAgentMemory(storage, { agentId, query, conversationId: null, limit: 5 })
      ).results.map((item) => item.entry.subject);
    expect(await recall("apps layout")).toEqual(["apps/layout", "apps/style"]);
    expect(await recall("layout")).toEqual(["apps/layout"]);
    expect(await recall("apps/layout")).toEqual(["apps/layout"]);
    expect(await recall("apps/cli/src/style.ts")).toEqual(["apps/style"]);
    expect(await recall("module,")).toEqual(["apps/layout"]);
    expect(await recall("... / -")).toEqual([]);
  });

  /** Publishes one version that gives each entry its text, or takes the item away for `null`. */
  async function publish(
    storage: ProjectStorage,
    items: readonly { of: AgentMemoryEntry; removed?: true }[],
  ): Promise<void> {
    const contents = new Map<string, Uint8Array>();
    const changes = items.map(({ of, removed }) => {
      const itemId = agentMemoryItemId(of.agentId, of.subject);
      if (removed) return { itemId, kind: "agent_memory" as const, contentHash: null };
      const bytes = serializeAgentMemoryEntry(of);
      const contentHash = sha256(bytes);
      contents.set(contentHash, bytes);
      return { itemId, kind: "agent_memory" as const, contentHash };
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

  it("finds an agent's old and removed entries however much other agents wrote since", async () => {
    const storage = await project();
    const old = entry({ subject: "old/lesson", text: "Fold the ledger once." });
    const gone = entry({ subject: "gone/lesson", text: "Fold the ledger twice." });
    const theirs = entry({ agentId: other, subject: "their/lesson", text: "Fold the ledger." });
    await publish(storage, [{ of: old }, { of: gone }, { of: theirs }]);
    await publish(storage, [
      { of: gone, removed: true },
      { of: theirs, removed: true },
    ]);
    // Three versions of 200 texts: a recall used to look through the 512 newest of all agents.
    for (let batch = 0; batch < 3; batch += 1)
      await publish(
        storage,
        Array.from({ length: 200 }, (_, count) => ({
          of: entry({ agentId: other, subject: `other/${batch}-${count}`, text: "Fold it." }),
        })),
      );
    const found = await recallAgentMemory(storage, {
      agentId,
      query: "fold ledger",
      conversationId: null,
      limit: 5,
    });
    expect(found.results.map((item) => [item.entry.subject, item.current])).toEqual([
      ["old/lesson", true],
      ["gone/lesson", false],
    ]);
  });

  it("counts the texts it could not read and those past its limit", async () => {
    const storage = await project();
    const versions = Array.from({ length: RECALL_REPLACED_LIMIT + 3 }, (_, count) =>
      entry({ subject: "ledger/fold", text: `Fold the ledger, take ${count}.` }),
    );
    // One item with a long history, in the ledger alone: writing each version would take seconds.
    const bytes = versions.map((version) => serializeAgentMemoryEntry(version));
    await publish(storage, [{ of: versions.at(-1)! }]);
    const itemId = agentMemoryItemId(agentId, "ledger/fold");
    const long = withLedger(storage, {
      history: new Map([
        [itemId, bytes.map((text, index) => ({ version: index + 1, contentHash: sha256(text) }))],
      ]),
    });
    // Only the current text and the newest replaced one are in the store.
    await storage.artifacts.put(bytes.at(-2)!);
    const recall = await recallAgentMemory(long, {
      agentId,
      query: "ledger",
      conversationId: null,
      limit: 5,
    });
    expect(recall.results.map((item) => item.current)).toEqual([true, false]);
    expect(recall).toMatchObject({ unreadable: RECALL_REPLACED_LIMIT - 1, unsearched: 2 });
  });

  it("counts an unreadable text as the agent's only when the item says whose it is", async () => {
    const storage = await project();
    const mine = entry({ subject: "ledger/fold", text: "Fold the ledger once." });
    const theirs = entry({ agentId: other, subject: "ledger/theirs", text: "Fold it." });
    await publish(storage, [{ of: mine }, { of: theirs }]);
    const ledger = readKnowledgeStore(storage);
    const lost = (name: string) => sha256(`no text is stored for ${name}`);
    const recallWith = async (losing: Record<string, "current" | "older">) => {
      const history = new Map(ledger.history);
      const items = new Map(ledger.items);
      for (const [itemId, what] of Object.entries(losing)) {
        const [kept] = history.get(itemId) ?? [];
        const missing = { version: what === "older" ? 0 : 9, contentHash: lost(itemId) };
        history.set(
          itemId,
          what === "older" ? [missing, kept!] : [...(kept ? [kept] : []), missing],
        );
        if (what === "current")
          items.set(itemId, {
            ...ledger.items.values().next().value!,
            itemId,
            contentHash: lost(itemId),
          });
      }
      const { results, ...missed } = await recallAgentMemory(
        withLedger(storage, { history, items }),
        {
          agentId,
          query: "ledger",
          conversationId: null,
          limit: 5,
        },
      );
      expect(results.map((item) => item.entry.subject)).toEqual(["ledger/fold"]);
      return missed;
    };
    const mineId = agentMemoryItemId(agentId, mine.subject);
    const theirsId = agentMemoryItemId(other, theirs.subject);
    const none = { unreadable: 0, unowned: 0, unsearched: 0 };
    expect(await recallWith({ [mineId]: "older" })).toEqual({ ...none, unreadable: 1 });
    expect(await recallWith({ [mineId]: "current" })).toEqual({ ...none, unreadable: 1 });
    expect(await recallWith({ [theirsId]: "older" })).toEqual(none);
    expect(await recallWith({ [theirsId]: "current" })).toEqual(none);
    expect(await recallWith({ [`memory_${"f".repeat(24)}`]: "current" })).toEqual({
      ...none,
      unowned: 1,
    });
  });

  it("keeps an item its agent's when an older text of it names another agent", async () => {
    const storage = await project();
    const mine = entry({ subject: "ledger/fold", text: "Fold the ledger once." });
    const theirs = entry({ agentId: other, subject: "ledger/theirs", text: "Fold the ledger." });
    // The last of three versions, so the two older ones made below have versions of their own.
    await publish(storage, [{ of: theirs }]);
    await publish(storage, [{ of: entry({ agentId: other, subject: "ledger/more" }) }]);
    await publish(storage, [{ of: mine }]);
    const ledger = readKnowledgeStore(storage);
    const mineId = agentMemoryItemId(agentId, mine.subject);
    const [kept] = ledger.history.get(mineId)!;
    const older = [
      { version: 1, contentHash: sha256("no text is stored for this version") },
      { version: 2, contentHash: sha256(serializeAgentMemoryEntry(theirs)) },
    ];
    const history = new Map(ledger.history).set(mineId, [...older, kept!]);
    const { results, ...missed } = await recallAgentMemory(withLedger(storage, { history }), {
      agentId,
      query: "ledger",
      conversationId: null,
      limit: 5,
    });
    expect(results.map((item) => item.entry.text)).toEqual(["Fold the ledger once."]);
    expect(missed).toEqual({ unreadable: 1, unowned: 0, unsearched: 0 });
  });
});

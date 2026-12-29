import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { FileSystemCas } from "@lervo/cas";
import { SQLiteEventStore } from "@lervo/event-store-sqlite";
import {
  applyInitPlan,
  createInitPlan,
  loadProjectManifest,
  resolveProjectPaths,
} from "@lervo/project";
import type { ProjectStorage } from "@lervo/project-storage";
import { agentMemoryRemarked, sha256, type AgentMemoryEntry } from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it, vi } from "vitest";

import { readReachedItems, settleTurnEffects } from "../src/agent-memory-effects.js";
import type { QueuedAgentMemoryTurn } from "../src/agent-memory-queue.js";
import { readAgentMemory, recordAgentMemory } from "../src/agent-memory-store.js";
import { turnCommits, type AgentMemoryTurnRead } from "../src/agent-memory-turn.js";
import { recordKnowledgeDelivery } from "../src/knowledge-store-delivery.js";

const execute = promisify(execFile);
const roots: string[] = [];
const opened: { close(): unknown }[] = [];
afterEach(async () => {
  await Promise.all(opened.splice(0).map((handle) => handle.close()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const agentId = `agt_${"a".repeat(24)}`;
const session = `sha256:${"5".repeat(64)}`;
const commit = "c".repeat(40);
const now = new Date("2026-12-01T12:00:00.000Z");

async function project(): Promise<ProjectStorage> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-memory-effects-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_memory_effects1" }));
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

const result: AgentMemoryEntry = {
  schemaVersion: 1,
  agentId,
  workspaceId: null,
  subject: "parser/first",
  kind: "result",
  text: "Added the parser.",
  scope: { paths: ["src/"], actions: [] },
  source: {
    origin: "agent_record",
    sessionDigest: null,
    workDigest: null,
    evidence: [{ kind: "commit", sha: commit.slice(0, 9) }],
  },
  anchors: [{ kind: "plan_item", itemId: `pli_${"c".repeat(24)}` }],
  closesOn: [],
  level: "agent",
  recordedAt: "2026-12-01T10:00:00.000Z",
};

/** Why a review sent the same work back: it names the work as evidence only (ADR-0885). */
const feedback: AgentMemoryEntry = {
  ...result,
  subject: `sent-back/${"d".repeat(24)}/00000000`,
  kind: "feedback",
  text: "A reviewer found a problem with the parser.",
  source: {
    origin: "observed",
    sessionDigest: null,
    workDigest: null,
    evidence: [
      { kind: "plan_item", itemId: `pli_${"d".repeat(24)}` },
      { kind: "plan_item", itemId: `pli_${"c".repeat(24)}` },
    ],
  },
  anchors: [],
  recordedAt: "2026-12-01T11:05:00.000Z",
};

const turn = {
  schemaVersion: 1,
  agentId,
  workspaceId: null,
  provider: "claude",
  providerSessionDigest: sha256("claude\0session"),
  knowledgeSessionDigest: session,
  contextEventId: `evt_${"e".repeat(24)}`,
  start: null,
  end: null,
  startedAt: "2026-12-01T11:00:00.000Z",
  enqueuedAt: "2026-12-01T11:30:00.000Z",
  revisionBefore: null,
  revisionAfter: null,
  held: null,
} satisfies QueuedAgentMemoryTurn;

const revert = "b".repeat(40);

function read(overrides: Partial<AgentMemoryTurnRead> = {}): AgentMemoryTurnRead {
  return {
    checks: "failed",
    reverts: [{ revert, reverted: commit }],
    ...overrides,
  };
}

describe("what followed an entry, and a revert (ADR-0693 decisions 4 and 5)", () => {
  it("records each reached entry's effect once, and whether the turn reverted its commit", async () => {
    const storage = await project();
    const { itemId } = await recordAgentMemory(storage, {
      entry: result,
      checkEvidence: async () => ({ verdict: "verified" }),
    });
    recordKnowledgeDelivery(
      storage,
      {
        sessionDigest: session,
        agentId,
        adapter: "claude",
        turnDigest: sha256("turn"),
        version: 1,
        trigger: "tool_call",
        decision: "context",
        selectedRuleIds: [],
        loadedRuleIds: [],
        omittedRules: [],
        outputCharacters: 20,
        memory: {
          selectedMemoryIds: [itemId],
          loadedMemory: [{ itemId, form: "text", anchors: "none" }],
          omittedMemory: [],
        },
      },
      new Date("2026-12-01T11:10:00.000Z"),
    );
    await recordAgentMemory(storage, {
      entry: feedback,
      checkEvidence: async () => ({ verdict: "verified" }),
    });
    // Lervo marks both later (ADR-1087); which of them was written first stays as it was.
    for (const { entry, contentHash } of (await readAgentMemory(storage, agentId)).entries)
      await recordAgentMemory(storage, {
        entry: agentMemoryRemarked(
          entry,
          { heldAgainstCanon: null },
          entry.kind === "result" ? "2026-12-01T11:20:00.000Z" : "2026-12-01T11:40:00.000Z",
        ),
        checkEvidence: async () => ({ verdict: "verified" }),
        expectedContentHash: contentHash,
      });
    const reached = readReachedItems(storage, [turn]).byTurn.get(turn.contextEventId)!;
    expect([...reached]).toEqual([itemId]);
    await settleTurnEffects({ store: storage, turn, read: read(), reached, now });
    await settleTurnEffects({ store: storage, turn, read: read(), reached, now });
    const effects = storage.events
      .list({ afterSeq: 0, limit: 50, types: ["knowledge.memory.effect_recorded"] })
      .map((event) => event.payload);
    expect(effects).toEqual([
      expect.objectContaining({
        itemId,
        agentId,
        sessionDigest: session,
        workDigest: sha256(turn.contextEventId),
        checks: "failed",
        corrected: true,
        reverted: true,
      }),
    ]);
    // Dormancy is decided from the base branch, never from one turn's reverts.
    expect((await readAgentMemory(storage, agentId)).entries[0]?.entry.dormant ?? null).toBeNull();
  });

  it("records nothing for a turn whose session received no entry's text", async () => {
    const storage = await project();
    await recordAgentMemory(storage, {
      entry: result,
      checkEvidence: async () => ({ verdict: "verified" }),
    });
    const reached = readReachedItems(storage, [turn]).byTurn.get(turn.contextEventId)!;
    expect(reached.size).toBe(0);
    await settleTurnEffects({ store: storage, turn, read: read({ reverts: [] }), reached, now });
    expect(
      storage.events.list({ afterSeq: 0, limit: 50, types: ["knowledge.memory.effect_recorded"] }),
    ).toEqual([]);
    expect((await readAgentMemory(storage, agentId)).entries[0]?.entry.dormant).toBeUndefined();
  });
});

describe("which entries each queued turn reached (pli_8eed97c4)", () => {
  it("reads the deliveries once, only after the lowest sequence a turn kept at its prompt, and gives each turn only its own window", async () => {
    const storage = await project();
    const other = `sha256:${"6".repeat(64)}`;
    const subject = `mem_${"9".repeat(24)}`;
    const deliver = (sessionDigest: string, itemId: string, at: string) =>
      recordKnowledgeDelivery(
        storage,
        {
          sessionDigest,
          agentId,
          adapter: "claude",
          turnDigest: sha256(`${sessionDigest}\0${itemId}\0${at}`),
          version: 1,
          trigger: "tool_call",
          decision: "context",
          selectedRuleIds: [],
          loadedRuleIds: [],
          omittedRules: [],
          outputCharacters: 20,
          memory: {
            selectedMemoryIds: [itemId, subject],
            loadedMemory: [
              { itemId, form: "text", anchors: "none" },
              { itemId: subject, form: "subject", anchors: "none" },
            ],
            omittedMemory: [],
          },
        },
        new Date(at),
      );
    const [first, second, elsewhere, earlier] = ["1", "2", "3", "4"].map(
      (digit) => `mem_${digit.repeat(24)}`,
    );
    // Recorded before the prompt: one inside the turn's time span, as a clock that ran behind
    // would write it, so only the kept sequence leaves it out.
    const unread = [
      deliver(session, `mem_${"5".repeat(24)}`, "2026-11-01T11:10:00.000Z"),
      deliver(session, earlier!, "2026-12-01T11:20:00.000Z"),
    ];
    const atPrompt = storage.events.latestSeq!()!;
    deliver(session, first!, "2026-12-01T11:10:00.000Z");
    deliver(session, second!, "2026-12-01T11:40:00.000Z");
    deliver(other, elsewhere!, "2026-12-01T11:10:00.000Z");
    const kept = { ...turn, knowledgeSeqAtPrompt: atPrompt };
    const later = {
      ...kept,
      contextEventId: `evt_${"f".repeat(24)}`,
      knowledgeSeqAtPrompt: atPrompt + 2,
      startedAt: "2026-12-01T11:31:00.000Z",
      enqueuedAt: "2026-12-01T12:00:00.000Z",
    };
    const unsessioned = {
      ...turn,
      contextEventId: `evt_${"d".repeat(24)}`,
      knowledgeSessionDigest: null,
    };
    const list = vi.spyOn(storage.events, "list");
    const reached = readReachedItems(storage, [kept, later, unsessioned]);
    expect(list).toHaveBeenCalledTimes(1);
    expect(list.mock.calls[0]![0]!.afterSeq).toBe(atPrompt);
    const listed = list.mock.results.flatMap(({ value }) =>
      (value as { eventId: string }[]).map(({ eventId }) => eventId),
    );
    expect(listed).toHaveLength(3);
    for (const eventId of unread) expect(listed).not.toContain(eventId);
    expect(reached.fromStart).toBe(0);
    expect([...reached.byTurn.get(kept.contextEventId)!]).toEqual([first]);
    expect([...reached.byTurn.get(later.contextEventId)!]).toEqual([second]);
    expect(reached.byTurn.has(unsessioned.contextEventId)).toBe(false);
    list.mockClear();
    expect(readReachedItems(storage, [unsessioned]).byTurn.size).toBe(0);
    expect(list).not.toHaveBeenCalled();
    // A turn whose prompt kept no sequence is read from the store's start, and counted.
    const unknown = readReachedItems(storage, [kept, turn]);
    expect(list.mock.calls[0]![0]!.afterSeq).toBe(0);
    expect(unknown.fromStart).toBe(1);
    expect([...unknown.byTurn.get(turn.contextEventId)!]).toEqual([earlier, first]);
  });
});

describe("the turn's own commits and reverts (ADR-0693 decision 5)", () => {
  it("reads only the turn's own branch, pairs each revert, and cancels a reverted revert", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-memory-reverts-"));
    roots.push(root);
    const git = async (...args: string[]) =>
      (
        await execute("git", [
          "-C",
          root,
          "-c",
          "user.name=T",
          "-c",
          "user.email=t@lervo.invalid",
          ...args,
        ])
      ).stdout.trim();
    await git("init", "-q", "-b", "main");
    await writeFile(resolve(root, "a.txt"), "1\n");
    await git("add", ".");
    await git("commit", "-q", "-m", "base");
    const base = await git("rev-parse", "HEAD");
    await writeFile(resolve(root, "a.txt"), "2\n");
    await git("commit", "-q", "-am", "change");
    const change = await git("rev-parse", "HEAD");
    await git("revert", "--no-edit", "HEAD");
    const reverted = await git("rev-parse", "HEAD");
    const span = (before: string, after: string) => ({
      ...turn,
      revisionBefore: before,
      revisionAfter: after,
      startedAt: new Date(Date.now() - 600_000).toISOString(),
      enqueuedAt: new Date(Date.now() + 600_000).toISOString(),
    });
    expect(await turnCommits(root, span(base, reverted))).toEqual({
      commits: [reverted, change],
      reverts: [{ revert: reverted, reverted: change }],
    });
    // Reverting the revert in the same turn undoes it: only the pair that wakes stands.
    await git("revert", "--no-edit", "HEAD");
    const again = await git("rev-parse", "HEAD");
    expect((await turnCommits(root, span(base, again))).reverts).toEqual([
      { revert: again, reverted },
    ]);
    // A turn that ended on another branch made none of those commits.
    await git("checkout", "-q", "-b", "side", base);
    await writeFile(resolve(root, "b.txt"), "x\n");
    await git("add", ".");
    await git("commit", "-q", "-m", "side");
    expect(await turnCommits(root, span(again, await git("rev-parse", "HEAD")))).toEqual({
      commits: [],
      reverts: [],
    });
    // Commits older than the turn are not its own.
    expect(
      await turnCommits(root, {
        ...span(base, reverted),
        startedAt: new Date(Date.now() + 3_600_000).toISOString(),
        enqueuedAt: new Date(Date.now() + 7_200_000).toISOString(),
      }),
    ).toEqual({ commits: [], reverts: [] });
  });
});

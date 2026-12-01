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
  readEffectNotices,
  resolveProjectPaths,
} from "@lervo/project";
import type { ProjectStorage } from "@lervo/project-storage";
import {
  selectAgentMemoryAtStart,
  sha256,
  type AgentMemoryEntry,
} from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it } from "vitest";

import { settleTurnEffects } from "../src/agent-memory-effects.js";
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
  anchors: [],
  closesOn: [],
  level: "agent",
  recordedAt: "2026-12-01T10:00:00.000Z",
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
    prompt: "Fix the parser.",
    reply: "Reverted it.",
    evidence: { commits: [], pullRequests: [], planItems: [], tags: [] },
    closedPlanItems: [],
    checks: "failed",
    reverts: [{ revert, reverted: commit }],
    ...overrides,
  };
}

describe("what followed an entry, and a revert (ADR-0693 decisions 4 and 5)", () => {
  it("records each reached entry's effect once, and puts a reverted result to rest", async () => {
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
    const agreed = [{ kind: "feedback", subject: "parser/first" }];
    await settleTurnEffects({
      store: storage,
      turn,
      read: read(),
      agreed,
      root: storage.paths.repositoryRoot,
      now,
    });
    await settleTurnEffects({
      store: storage,
      turn,
      read: read(),
      agreed,
      root: storage.paths.repositoryRoot,
      now,
    });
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
    const [stored] = (await readAgentMemory(storage, agentId)).entries;
    // It names the revert itself, and the result's commits the revert undid.
    expect(stored?.entry.dormant).toMatchObject({
      reason: "reverted",
      revertCommit: revert,
      revertedCommits: [commit.slice(0, 9)],
    });
    expect((await readEffectNotices(storage.paths.repositoryRoot)).at(-1)).toMatchObject({
      effect: "agent_memory_dormant",
      targets: [itemId, revert],
    });
    // A dormant entry is not delivered.
    expect(
      selectAgentMemoryAtStart({
        entries: [stored!],
        states: new Map(),
        conversationId: null,
        characterLimit: 2000,
      }).text,
    ).toBe("");
  });

  it("records nothing for a turn whose session received no entry's text", async () => {
    const storage = await project();
    await recordAgentMemory(storage, {
      entry: result,
      checkEvidence: async () => ({ verdict: "verified" }),
    });
    await settleTurnEffects({
      store: storage,
      turn,
      read: read({ reverts: [] }),
      agreed: [],
      root: storage.paths.repositoryRoot,
      now,
    });
    expect(
      storage.events.list({ afterSeq: 0, limit: 50, types: ["knowledge.memory.effect_recorded"] }),
    ).toEqual([]);
    expect((await readAgentMemory(storage, agentId)).entries[0]?.entry.dormant).toBeUndefined();
  });

  it("leaves a partly reverted result awake, and wakes one whose revert was reverted", async () => {
    const storage = await project();
    const root = storage.paths.repositoryRoot;
    const second = "e".repeat(40);
    const both: AgentMemoryEntry = {
      ...result,
      source: {
        ...result.source,
        evidence: [
          { kind: "commit", sha: commit.slice(0, 9).toUpperCase() },
          { kind: "commit", sha: second },
        ],
      },
    };
    await recordAgentMemory(storage, {
      entry: both,
      checkEvidence: async () => ({ verdict: "verified" }),
    });
    const settle = (reverts: AgentMemoryTurnRead["reverts"]) =>
      settleTurnEffects({ store: storage, turn, read: read({ reverts }), agreed: [], root, now });
    await settle([{ revert, reverted: commit }]);
    expect((await readAgentMemory(storage, agentId)).entries[0]?.entry.dormant ?? null).toBeNull();
    await settle([
      { revert, reverted: commit.slice(0, 7) },
      { revert, reverted: second },
    ]);
    expect((await readAgentMemory(storage, agentId)).entries[0]?.entry.dormant).toMatchObject({
      revertCommit: revert,
    });
    await settle([{ revert: "d".repeat(40), reverted: revert.slice(0, 10) }]);
    expect((await readAgentMemory(storage, agentId)).entries[0]?.entry.dormant ?? null).toBeNull();
    expect((await readEffectNotices(root)).at(-1)).toMatchObject({ effect: "agent_memory_awake" });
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

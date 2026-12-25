import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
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
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { checkAgentMemoryAgainstCanon } from "../src/agent-memory-canon.js";
import { recordAgentMemory } from "../src/agent-memory-store.js";
import { runGovernedCaptureCall } from "../src/instruction-capture-assessment.js";
import { recordKnowledgeDelivery } from "../src/knowledge-store-delivery.js";

// ADR-0951: how many calls the check against canon makes in a cycle, and which entries get them.

vi.mock("../src/instruction-capture-assessment.js", () => ({ runGovernedCaptureCall: vi.fn() }));
const governed = vi.mocked(runGovernedCaptureCall);

const roots: string[] = [];
const opened: { close(): unknown }[] = [];
const asked: string[] = [];
beforeEach(() => {
  asked.length = 0;
  governed.mockReset();
  governed.mockImplementation(async (input) => {
    const request = (await input.request()) as unknown as { untrustedEntry: { subject: string } };
    asked.push(request.untrustedEntry.subject);
    const value = { schemaVersion: 1, verdict: "consistent", ruleIds: [] };
    return { status: "assessed", provider: "claude", value, usage: null };
  });
});
afterEach(async () => {
  await Promise.all(opened.splice(0).map((handle) => handle.close()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const agentId = `agt_${"a".repeat(24)}`;
const ruleIds = [`rule_${"1".repeat(24)}`, `rule_${"2".repeat(24)}`];
const digest = (index: number) => `sha256:${index.toString(16).padStart(64, "0")}`;
const start = "2026-12-01T12:00:00.000Z";

/** A project whose rules take two calls for one entry. */
async function project(): Promise<ProjectStorage> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-memory-pace-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_memory_pace001" }));
  await mkdir(resolve(root, "docs/instructions/generated"), { recursive: true });
  for (const id of ruleIds)
    await writeFile(
      resolve(root, `docs/instructions/generated/${id}.md`),
      `# Rule ${id}\n\n${"Keep every line short. ".repeat(600)}\n`,
    );
  const paths = resolveProjectPaths(root);
  const manifest = await loadProjectManifest(root);
  const events = await SQLiteEventStore.open({
    path: paths.eventDatabase,
    projectId: manifest.projectId,
    writableEventSchemaVersion: 22,
  });
  opened.push(events);
  return {
    manifest,
    paths,
    events,
    artifacts: await FileSystemCas.open(paths.cas),
    writableEventSchemaVersion: 22,
    close: async () => {},
  };
}

/** Records one lesson per subject, each written an hour after the one before it. */
async function lessons(storage: ProjectStorage, subjects: readonly string[]) {
  const itemIds = new Map<string, string>();
  for (const [hour, subject] of subjects.entries()) {
    const entry: AgentMemoryEntry = {
      schemaVersion: 1,
      agentId,
      workspaceId: null,
      subject,
      kind: "decision",
      text: `A lesson on ${subject}.`,
      scope: { paths: [], actions: ["merge"] },
      source: { origin: "agent_record", sessionDigest: null, workDigest: null, evidence: [] },
      anchors: [],
      closesOn: [],
      level: "agent",
      recordedAt: `2026-12-01T0${hour}:00:00.000Z`,
    };
    const { itemId } = await recordAgentMemory(storage, {
      entry,
      checkEvidence: async () => ({ verdict: "verified" }),
    });
    itemIds.set(subject, itemId);
  }
  return itemIds;
}

let delivery = 0;
function deliver(storage: ProjectStorage, itemId: string, form: "text" | "subject", at: string) {
  delivery += 1;
  recordKnowledgeDelivery(
    storage,
    {
      sessionDigest: digest(delivery),
      agentId,
      adapter: "claude",
      turnDigest: digest(delivery),
      version: 1,
      trigger: "tool_call",
      decision: "context",
      selectedRuleIds: [],
      loadedRuleIds: [],
      omittedRules: [],
      outputCharacters: 10,
      memory: {
        selectedMemoryIds: [itemId],
        loadedMemory: [{ itemId, form, anchors: "none" }],
        omittedMemory: [],
      },
    },
    new Date(at),
  );
}

function context(storage: ProjectStorage, now: () => Date = () => new Date(start)) {
  return {
    storage,
    provider: "claude" as const,
    signal: new AbortController().signal,
    liveWorkPending: async () => false,
    now,
  };
}

const reachedFile = (storage: ProjectStorage) =>
  resolve(storage.paths.repositoryRoot, ".lervo/state/knowledge/agent-memory/reached.json");

describe("the pace of the check against canon (ADR-0951)", () => {
  it("makes its own eight calls, and leaves the turn's one call to the work beside it", async () => {
    const storage = await project();
    await lessons(storage, ["a", "b", "c", "d", "e"]);
    for (const remaining of [1, 0]) {
      const providerQuantum = { remaining };
      const result = await checkAgentMemoryAgainstCanon(
        { ...context(storage), providerQuantum },
        storage,
      );
      // Two calls for each entry: four entries in the first cycle, the fifth in the second.
      expect(result).toMatchObject(
        remaining === 1 ? { calls: 8, checked: 4, due: 1 } : { calls: 2, checked: 1, due: 0 },
      );
      expect(providerQuantum.remaining).toBe(remaining);
    }
    expect(governed.mock.calls.some(([input]) => "providerQuantum" in input.context)).toBe(false);
  });

  it("starts no call once five minutes have passed, and goes on where it stopped", async () => {
    const storage = await project();
    await lessons(storage, ["a", "b"]);
    let minutes = 0;
    const answer = governed.getMockImplementation()!;
    governed.mockImplementation(async (input) => {
      minutes += 2;
      return answer(input);
    });
    const clock = () => new Date(Date.parse(start) + minutes * 60_000);
    expect(await checkAgentMemoryAgainstCanon(context(storage, clock), storage)).toMatchObject({
      calls: 3,
      checked: 1,
      due: 1,
      deferred: false,
    });
    expect(await checkAgentMemoryAgainstCanon(context(storage, clock), storage)).toMatchObject({
      calls: 1,
      checked: 1,
      due: 0,
    });
  });

  it("asks first about the entry whose text an agent last received", async () => {
    const storage = await project();
    const itemIds = await lessons(storage, ["old", "named", "newest"]);
    // Deliveries before the first read stay unread: its cost never follows the store's history.
    deliver(storage, itemIds.get("named")!, "text", "2026-12-01T09:00:00.000Z");
    governed.mockResolvedValueOnce({ status: "deferred", reason: "knowledge_provider_paused" });
    const listed = vi.spyOn(storage.events, "list");
    const deferred = await checkAgentMemoryAgainstCanon(context(storage), storage);
    expect(deferred).toMatchObject({ calls: 0, due: 3, deferred: true });
    const starts = listed.mock.calls.flatMap(([query]) =>
      query?.types?.includes("knowledge.delivery.recorded") ? [query.afterSeq] : [],
    );
    expect(starts).toEqual([storage.events.latestSeq?.()]);
    expect(JSON.parse(await readFile(reachedFile(storage), "utf8"))).toMatchObject({ at: {} });

    deliver(storage, itemIds.get("old")!, "text", "2026-12-01T10:00:00.000Z");
    // A subject line gives the agent no lesson to follow, so it moves nothing.
    deliver(storage, itemIds.get("named")!, "subject", "2026-12-01T11:00:00.000Z");
    await checkAgentMemoryAgainstCanon(context(storage), storage);
    expect(asked).toEqual(["old", "old", "newest", "newest", "named", "named"]);
  });

  it("falls back to the time written when the record of deliveries does not read", async () => {
    const storage = await project();
    const itemIds = await lessons(storage, ["old", "newest"]);
    deliver(storage, itemIds.get("old")!, "text", "2026-12-01T10:00:00.000Z");
    await mkdir(resolve(reachedFile(storage), ".."), { recursive: true });
    await writeFile(reachedFile(storage), '{"schemaVersion":1,"afterSeq":0,"at":{"x":1}}');
    await checkAgentMemoryAgainstCanon(context(storage), storage);
    expect(asked).toEqual(["newest", "newest", "old", "old"]);
  });

  it("keeps the last delivery of current entries only, and writes nothing when nothing is new", async () => {
    const storage = await project();
    const itemIds = await lessons(storage, ["a"]);
    const kept = async () =>
      (JSON.parse(await readFile(reachedFile(storage), "utf8")) as { at: object }).at;
    await checkAgentMemoryAgainstCanon(context(storage), storage);
    deliver(storage, itemIds.get("a")!, "text", "2026-12-01T10:00:00.000Z");
    deliver(storage, `memory_${"f".repeat(24)}`, "text", "2026-12-01T10:00:00.000Z");
    // A write replaces the file, so a file left alone keeps its number.
    const files = new Set<number>();
    for (let read = 0; read < 3; read += 1) {
      await checkAgentMemoryAgainstCanon(context(storage), storage);
      expect(await kept()).toEqual({ [itemIds.get("a")!]: "2026-12-01T10:00:00.000Z" });
      files.add((await stat(reachedFile(storage))).ino);
    }
    expect(files.size).toBe(1);
  });
});

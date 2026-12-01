import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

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
  agentMemoryReaches,
  parseAgentMemoryRiseResponse,
  sha256,
  type AgentMemoryEntry,
} from "@lervo/repository-knowledge";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { riseAgentMemory } from "../src/agent-memory-rise.js";
import { readAgentMemory, recordAgentMemory } from "../src/agent-memory-store.js";
import { runGovernedCaptureCall } from "../src/instruction-capture-assessment.js";

vi.mock("../src/instruction-capture-assessment.js", () => ({ runGovernedCaptureCall: vi.fn() }));
const governed = vi.mocked(runGovernedCaptureCall);

const roots: string[] = [];
const opened: { close(): unknown }[] = [];
beforeEach(() => {
  governed.mockReset();
});
afterEach(async () => {
  await Promise.all(opened.splice(0).map((handle) => handle.close()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const noel = `agt_${"a".repeat(24)}`;
const haru = `agt_${"b".repeat(24)}`;
const orin = `agt_${"c".repeat(24)}`;
const roles = new Map([
  [noel, "core-engineer"],
  [haru, "core-engineer"],
  [orin, "reviewer"],
]);
const now = new Date("2026-12-01T12:00:00.000Z");

async function project(): Promise<ProjectStorage> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-memory-rise-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_memory_rise001" }));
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

function lesson(
  agentId: string,
  subject: string,
  turn: string,
  overrides: Partial<AgentMemoryEntry> = {},
): AgentMemoryEntry {
  return {
    schemaVersion: 1,
    agentId,
    workspaceId: null,
    subject,
    kind: "feedback",
    text: "Run the hook bundle build before pushing a runtime change.",
    scope: { paths: ["packages/repository-knowledge-runtime/"], actions: ["push"] },
    source: { origin: "turn_capture", sessionDigest: null, workDigest: sha256(turn), evidence: [] },
    anchors: [],
    closesOn: [],
    level: "agent",
    recordedAt: "2026-12-01T10:00:00.000Z",
    ...overrides,
  };
}

function context(storage: ProjectStorage) {
  return {
    storage,
    provider: "claude" as const,
    signal: new AbortController().signal,
    liveWorkPending: async () => false,
    now: () => now,
  };
}

function answer(byStage: Record<string, unknown>) {
  governed.mockImplementation(async (input) => {
    const value = byStage[input.call.stage];
    return value === undefined
      ? { status: "failed" }
      : { status: "assessed", provider: "claude", value, usage: null };
  });
}

async function remember(storage: ProjectStorage, entry: AgentMemoryEntry) {
  return recordAgentMemory(storage, {
    entry,
    checkEvidence: async () => ({ verdict: "verified" }),
  });
}

describe("learning as a team (ADR-0693 decision 8)", () => {
  it("raises a lesson two agents of a role hold to the role, named in the notice with its undo", async () => {
    const storage = await project();
    const first = await remember(storage, lesson(noel, "build/hook-bundle", "turn-1"));
    const second = await remember(storage, lesson(haru, "runtime/bundle-check", "turn-2"));
    // A result never rises, even on the same subject.
    await remember(
      storage,
      lesson(haru, "build/merged", "turn-3", {
        kind: "result",
        source: {
          origin: "observed",
          sessionDigest: null,
          workDigest: null,
          evidence: [{ kind: "commit", sha: "abcdef1" }],
        },
      }),
    );
    answer({
      agent_memory_rise: {
        schemaVersion: 1,
        groups: [
          {
            indexes: [0, 1],
            subject: "build/hook-bundle",
            text: "Build the hook bundle before pushing a runtime change.",
            shape: "procedure",
          },
        ],
      },
      agent_memory_rise_check: { schemaVersion: 1, verdicts: [{ index: 0, verdict: "agree" }] },
    });
    expect(
      await riseAgentMemory(context(storage), storage, { roles: async () => roles }),
    ).toMatchObject({ rose: 1, deferred: false });
    // The proposal saw only the two lessons, never the result.
    const request = (await governed.mock.calls[0]![0].request()) as unknown as {
      lessons: unknown[];
    };
    expect(request.lessons).toHaveLength(2);
    const risen = (await readAgentMemory(storage, null)).entries.find(
      (stored) => stored.entry.level === "role",
    );
    expect(risen?.entry).toMatchObject({
      level: "role",
      kind: "feedback",
      rise: { role: "core-engineer", shape: "procedure" },
      source: { origin: "rise" },
    });
    expect(new Set(risen?.entry.rise?.sources)).toEqual(new Set([first.itemId, second.itemId]));
    expect(agentMemoryReaches(risen!.entry, haru, "core-engineer")).toBe(true);
    expect(agentMemoryReaches(risen!.entry, orin, "reviewer")).toBe(false);
    expect((await readEffectNotices(storage.paths.repositoryRoot)).at(-1)).toMatchObject({
      effect: "agent_memory_rose",
      undo: `lervo agent memory retire ${risen!.itemId}`,
    });
    // Not due again for six hours.
    expect(
      await riseAgentMemory(context(storage), storage, { roles: async () => roles }),
    ).toMatchObject({ rose: 0 });
  });

  it("raises nothing from one turn, or when the independent check disagrees", async () => {
    const storage = await project();
    await remember(storage, lesson(noel, "build/hook-bundle", "same-turn"));
    await remember(storage, lesson(haru, "runtime/bundle-check", "same-turn"));
    answer({
      agent_memory_rise: {
        schemaVersion: 1,
        groups: [
          {
            indexes: [0, 1],
            subject: "build/hook-bundle",
            text: "Build it first.",
            shape: "procedure",
          },
        ],
      },
      agent_memory_rise_check: { schemaVersion: 1, verdicts: [{ index: 0, verdict: "agree" }] },
    });
    expect(
      await riseAgentMemory(context(storage), storage, { roles: async () => roles }),
    ).toMatchObject({ rose: 0 });
  });

  it("reads only a group of at least two agents' lessons", () => {
    const lessons = [
      { agentId: noel, kind: "feedback", subject: "a", text: "x" },
      { agentId: noel, kind: "feedback", subject: "b", text: "y" },
      { agentId: haru, kind: "decision", subject: "c", text: "z" },
    ];
    const group = { subject: "a/b", text: "x", shape: "fact" };
    expect(
      parseAgentMemoryRiseResponse(
        { schemaVersion: 1, groups: [{ ...group, indexes: [0, 2] }] },
        lessons,
      ),
    ).toHaveLength(1);
    for (const indexes of [[0, 1], [0], [0, 9], [0, 0]])
      expect(() =>
        parseAgentMemoryRiseResponse(
          { schemaVersion: 1, groups: [{ ...group, indexes }] },
          lessons,
        ),
      ).toThrow(TypeError);
  });
});

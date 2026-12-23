import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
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
  agentMemoryReaches,
  parseAgentMemoryRiseResponse,
  sha256,
  type AgentMemoryEntry,
} from "@lervo/repository-knowledge";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  agentMemoryCanonKey,
  noteAgentMemoryCanonConsistent,
  readAgentMemoryCanonState,
  writeAgentMemoryCanonState,
} from "../src/agent-memory-canon-state.js";
import { riseAgentMemory } from "../src/agent-memory-rise.js";
import { listAgents } from "@lervo/agent-workforce";
import { readAgentMemory, recordAgentMemory } from "../src/agent-memory-store.js";
import { runGovernedCaptureCall } from "../src/instruction-capture-assessment.js";
import { readDeliverableKnowledgeRules } from "../src/knowledge-store-reads.js";

vi.mock("../src/instruction-capture-assessment.js", () => ({ runGovernedCaptureCall: vi.fn() }));
vi.mock("@lervo/agent-workforce", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@lervo/agent-workforce")>()),
  listAgents: vi.fn(),
}));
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
    const second = await remember(
      storage,
      lesson(haru, "runtime/bundle-check", "turn-2", { pathsFrom: "answered_turn" }),
    );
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
      agent_memory_rise_check: {
        schemaVersion: 1,
        verdicts: [{ index: 0, verdict: "agree", existing: [] }],
      },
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
      // One source holds without its paths, so the lesson does too.
      pathsFrom: "answered_turn",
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
      agent_memory_rise_check: {
        schemaVersion: 1,
        verdicts: [{ index: 0, verdict: "agree", existing: [] }],
      },
    });
    expect(
      await riseAgentMemory(context(storage), storage, { roles: async () => roles }),
    ).toMatchObject({ rose: 0 });
  });

  it("raises nothing from lessons that cite the same evidence", async () => {
    const storage = await project();
    const shared = { kind: "pull_request" as const, repository: "o/r", number: 900 };
    const cite = (turn: string) => ({
      origin: "turn_capture" as const,
      sessionDigest: null,
      workDigest: sha256(turn),
      evidence: [shared],
    });
    await remember(
      storage,
      lesson(noel, "build/hook-bundle", "turn-1", { source: cite("turn-1") }),
    );
    await remember(
      storage,
      lesson(haru, "runtime/bundle-check", "turn-2", { source: cite("turn-2") }),
    );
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
      agent_memory_rise_check: {
        schemaVersion: 1,
        verdicts: [{ index: 0, verdict: "agree", existing: [] }],
      },
    });
    // One event two agents saw is not a lesson.
    expect(
      await riseAgentMemory(context(storage), storage, { roles: async () => roles }),
    ).toMatchObject({ rose: 0 });
  });

  it("never writes a rise onto a lesson already there, such as one the owner retired", async () => {
    const storage = await project();
    await remember(storage, lesson(noel, "build/hook-bundle", "turn-1"));
    await remember(storage, lesson(haru, "runtime/bundle-check", "turn-2"));
    const retired = await remember(storage, {
      ...lesson(noel, "build/hook-bundle", "turn-0"),
      level: "role",
      source: { origin: "rise", sessionDigest: null, workDigest: null, evidence: [] },
      rise: {
        role: "core-engineer",
        sources: [`memory_${"1".repeat(24)}`, `memory_${"2".repeat(24)}`],
        shape: "procedure",
        at: now.toISOString(),
      },
      dormant: { reason: "retired", at: now.toISOString() },
    } as AgentMemoryEntry);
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
      agent_memory_rise_check: {
        schemaVersion: 1,
        verdicts: [{ index: 0, verdict: "agree", existing: [] }],
      },
    });
    expect(
      await riseAgentMemory(context(storage), storage, { roles: async () => roles }),
    ).toMatchObject({ rose: 0 });
    const still = (await readAgentMemory(storage, null)).entries.find(
      (entry) => entry.itemId === retired.itemId,
    );
    expect(still?.entry.dormant).toMatchObject({ reason: "retired" });
  });

  it("keeps a lesson the owner retired from coming back under another subject", async () => {
    const storage = await project();
    const retired = await remember(storage, {
      ...lesson(noel, "build/hook-bundle", "turn-0"),
      level: "role",
      source: { origin: "rise", sessionDigest: null, workDigest: null, evidence: [] },
      rise: {
        role: "core-engineer",
        sources: [`memory_${"1".repeat(24)}`, `memory_${"2".repeat(24)}`],
        shape: "procedure",
        at: now.toISOString(),
      },
      dormant: { reason: "retired", at: now.toISOString() },
    } as AgentMemoryEntry);
    await remember(storage, lesson(noel, "build/bundle-first", "turn-1"));
    await remember(storage, lesson(haru, "runtime/bundle-first", "turn-2"));
    answer({
      agent_memory_rise: {
        schemaVersion: 1,
        groups: [
          {
            indexes: [0, 1],
            subject: "build/hook-bundle-first",
            text: "Build the hook bundle first.",
            shape: "procedure",
          },
        ],
      },
      agent_memory_rise_check: {
        schemaVersion: 1,
        verdicts: [{ index: 0, verdict: "duplicate", existing: [0] }],
      },
    });
    const run = (at: Date) =>
      riseAgentMemory({ ...context(storage), now: () => at }, storage, {
        roles: async () => roles,
      });
    expect(await run(now)).toMatchObject({ rose: 0 });
    const check = (await governed.mock.calls[1]![0].request()) as unknown as {
      existing: { state: string }[];
    };
    expect(check.existing).toEqual([expect.objectContaining({ state: "retired" })]);
    expect((await readEffectNotices(storage.paths.repositoryRoot)).at(-1)).toMatchObject({
      effect: "agent_memory_rise_refused",
      targets: expect.arrayContaining([retired.itemId]),
    });
    // The refused lessons are not proposed again until one of them changes.
    governed.mockClear();
    expect(await run(new Date(now.getTime() + 7 * 3_600_000))).toMatchObject({ rose: 0 });
    expect(governed).not.toHaveBeenCalled();
  });

  it("reads a commit cited by its short and its full ID as one event", async () => {
    const storage = await project();
    const root = storage.paths.repositoryRoot;
    const git = (...args: string[]) =>
      promisify(execFile)("git", [
        "-C",
        root,
        "-c",
        "user.name=T",
        "-c",
        "user.email=t@l.invalid",
        ...args,
      ]);
    await git("init", "-q", "-b", "main");
    await git("commit", "-q", "--allow-empty", "-m", "event");
    const sha = (await git("rev-parse", "HEAD")).stdout.trim();
    const cite = (turn: string, cited: string) => ({
      origin: "turn_capture" as const,
      sessionDigest: null,
      workDigest: sha256(turn),
      evidence: [{ kind: "commit" as const, sha: cited }],
    });
    await remember(
      storage,
      lesson(noel, "build/hook-bundle", "turn-1", { source: cite("turn-1", sha.slice(0, 9)) }),
    );
    await remember(
      storage,
      lesson(haru, "runtime/bundle-check", "turn-2", { source: cite("turn-2", sha) }),
    );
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
      agent_memory_rise_check: {
        schemaVersion: 1,
        verdicts: [{ index: 0, verdict: "agree", existing: [] }],
      },
    });
    expect(
      await riseAgentMemory(context(storage), storage, { roles: async () => roles }),
    ).toMatchObject({ rose: 0 });
  });

  it("keeps a declined lesson in view past many newer ones, and refuses its exact text", async () => {
    const storage = await project();
    const roleLesson = (subject: string, text: string, overrides: Partial<AgentMemoryEntry> = {}) =>
      ({
        ...lesson(noel, subject, `turn-${subject}`),
        text,
        level: "role",
        source: { origin: "rise", sessionDigest: null, workDigest: null, evidence: [] },
        rise: {
          role: "core-engineer",
          sources: [`memory_${"1".repeat(24)}`, `memory_${"2".repeat(24)}`],
          shape: "procedure",
          at: now.toISOString(),
        },
        ...overrides,
      }) as AgentMemoryEntry;
    await remember(
      storage,
      roleLesson("build/declined", "Build the hook bundle first.", {
        dormant: { reason: "retired", at: now.toISOString() },
      }),
    );
    for (let index = 0; index < 17; index += 1)
      await remember(storage, roleLesson(`area/awake-${index}`, `Awake lesson ${index}.`));
    await remember(storage, lesson(noel, "build/bundle-first", "turn-1"));
    await remember(storage, lesson(haru, "runtime/bundle-first", "turn-2"));
    answer({
      agent_memory_rise: {
        schemaVersion: 1,
        groups: [
          {
            indexes: [0, 1],
            subject: "build/new-name",
            text: "Build the hook bundle first.",
            shape: "procedure",
          },
        ],
      },
      agent_memory_rise_check: {
        schemaVersion: 1,
        verdicts: [{ index: 0, verdict: "agree", existing: [] }],
      },
    });
    expect(
      await riseAgentMemory(context(storage), storage, { roles: async () => roles }),
    ).toMatchObject({ rose: 0 });
    const check = (await governed.mock.calls[1]![0].request()) as unknown as {
      existing: { state: string }[];
    };
    expect(check.existing[0]).toMatchObject({ state: "retired" });
    expect(check.existing).toHaveLength(18);
  });

  it("counts only the team's active agents, never Lervo's own", async () => {
    const storage = await project();
    await remember(storage, lesson(noel, "build/hook-bundle", "turn-1"));
    await remember(storage, lesson(haru, "runtime/bundle-check", "turn-2"));
    vi.mocked(listAgents).mockResolvedValue([
      { agentId: noel, roleId: "core-engineer", origin: "lervo", status: "active" },
      { agentId: haru, roleId: "core-engineer", origin: "team", status: "active" },
    ] as never);
    expect(await riseAgentMemory(context(storage), storage)).toMatchObject({ rose: 0 });
    expect(governed).not.toHaveBeenCalled();
  });

  it("offers a lasting team lesson once, and only after the check against canon settled it", async () => {
    const storage = await project();
    const root = storage.paths.repositoryRoot;
    const lasting = await remember(storage, {
      ...lesson(noel, "review/ask-twice", "turn-9"),
      kind: "decision",
      level: "repository",
      source: { origin: "rise", sessionDigest: null, workDigest: null, evidence: [] },
      rise: {
        role: null,
        sources: [`memory_${"1".repeat(24)}`, `memory_${"2".repeat(24)}`],
        shape: "instruction",
        at: new Date(now.getTime() - 15 * 86_400_000).toISOString(),
      },
    } as AgentMemoryEntry);
    const run = (at: Date) =>
      riseAgentMemory({ ...context(storage), now: () => at }, storage, {
        roles: async () => roles,
      });
    // Not checked against the owner rules yet: no offer, and no claim of a check that never ran.
    expect(await run(now)).toMatchObject({ offered: 0 });
    const stored = (await readAgentMemory(storage, null)).entries.find(
      (entry) => entry.itemId === lasting.itemId,
    )!;
    const { ruleSetDigest } = await readDeliverableKnowledgeRules(storage, root);
    const state = await readAgentMemoryCanonState(root);
    const key = agentMemoryCanonKey(stored);
    // A check that saw every rule in force settled it.
    const rule = "rule-in-force";
    state.rules = { digest: ruleSetDigest, keys: [rule], gap: null };
    noteAgentMemoryCanonConsistent(state, key, [rule]);
    await writeAgentMemoryCanonState(root, state, new Set([key]));
    const later = new Date(now.getTime() + 7 * 3_600_000);
    expect(await run(later)).toMatchObject({ offered: 1 });
    expect((await readEffectNotices(root)).at(-1)).toMatchObject({
      effect: "agent_memory_rule_offer",
      crossCheck: { reviewers: ["check against owner rules"] },
    });
    // Once, even after the notice journal moved on.
    expect(await run(new Date(later.getTime() + 7 * 3_600_000))).toMatchObject({ offered: 0 });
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

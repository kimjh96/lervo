import { execFile } from "node:child_process";
import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { listAgents } from "@lervo/agent-workforce";
import { FileSystemCas } from "@lervo/cas";
import { SQLiteEventStore } from "@lervo/event-store-sqlite";
import {
  applyInitPlan,
  createInitPlan,
  loadProjectManifest,
  resolveProjectPaths,
} from "@lervo/project";
import { inspectRepositoryCoordinationHome, type ProjectStorage } from "@lervo/project-storage";
import { sha256 } from "@lervo/repository-knowledge";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { runAgentMemoryCycle } from "../src/agent-memory-cycle.js";
import { keepPushedHeads } from "../src/agent-memory-pushed-heads.js";
import { settleTurnEffects } from "../src/agent-memory-effects.js";
import { enqueueAgentMemoryTurn, listAgentMemoryTurns } from "../src/agent-memory-queue.js";
import { readAgentMemory, recordAgentMemory } from "../src/agent-memory-store.js";
import { riseAgentMemory } from "../src/agent-memory-rise.js";
import {
  readAgentMemoryStepFailures,
  runAgentMemoryStep,
} from "../src/agent-memory-step-failures.js";
import { backfillLessonFiles } from "../src/agent-memory-lesson-files.js";
import { backfillSubjectOrigins } from "../src/agent-memory-subject-origins.js";
import { runGovernedCaptureCall } from "../src/instruction-capture-assessment.js";
import { terminalTranscriptPosition } from "../src/terminal-skill-queue.js";

vi.mock("../src/instruction-capture-assessment.js", () => ({ runGovernedCaptureCall: vi.fn() }));
const governed = vi.mocked(runGovernedCaptureCall);
vi.mock("@lervo/agent-workforce", async (actual) => {
  const workforce = await actual<typeof import("@lervo/agent-workforce")>();
  return { ...workforce, listAgents: vi.fn(workforce.listAgents) };
});
vi.mock("../src/agent-memory-rise.js", async (actual) => {
  const rise = await actual<typeof import("../src/agent-memory-rise.js")>();
  return { ...rise, riseAgentMemory: vi.fn(rise.riseAgentMemory) };
});
vi.mock("../src/agent-memory-lesson-files.js", async (actual) => {
  const files = await actual<typeof import("../src/agent-memory-lesson-files.js")>();
  return { ...files, backfillLessonFiles: vi.fn(files.backfillLessonFiles) };
});
vi.mock("../src/agent-memory-subject-origins.js", async (actual) => {
  const origins = await actual<typeof import("../src/agent-memory-subject-origins.js")>();
  return { ...origins, backfillSubjectOrigins: vi.fn(origins.backfillSubjectOrigins) };
});
vi.mock("../src/agent-memory-effects.js", async (actual) => {
  const effects = await actual<typeof import("../src/agent-memory-effects.js")>();
  return { ...effects, settleTurnEffects: vi.fn(effects.settleTurnEffects) };
});

const execute = promisify(execFile);
const roots: string[] = [];
const opened: { close(): unknown }[] = [];
const configured = process.env.CLAUDE_CONFIG_DIR;
let claudeHome = "";
beforeEach(async () => {
  claudeHome = await mkdtemp(resolve(tmpdir(), "lervo-memory-claude-"));
  roots.push(claudeHome);
  process.env.CLAUDE_CONFIG_DIR = claudeHome;
  governed.mockReset();
});
afterEach(async () => {
  if (configured === undefined) delete process.env.CLAUDE_CONFIG_DIR;
  else process.env.CLAUDE_CONFIG_DIR = configured;
  await Promise.all(opened.splice(0).map((handle) => handle.close()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const agentId = `agt_${"a".repeat(24)}`;
const now = new Date(Date.now() + 60_000);

/** A project at writer 21 in a git checkout with two commits: the turn made the second. */
async function project() {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-memory-capture-"));
  roots.push(root);
  const git = (...args: string[]) =>
    execute("git", ["-C", root, "-c", "user.name=T", "-c", "user.email=t@lervo.invalid", ...args]);
  await git("init", "-q", "-b", "main");
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_memory_capture1" }));
  await git("add", ".");
  await git("commit", "-q", "-m", "fixture");
  const before = (await git("rev-parse", "HEAD")).stdout.trim();
  await writeFile(resolve(root, "parser.ts"), "export const parse = () => 1;\n");
  await git("add", "parser.ts");
  await git("commit", "-q", "-m", "add the parser");
  const after = (await git("rev-parse", "HEAD")).stdout.trim();
  const paths = resolveProjectPaths(root);
  const events = await SQLiteEventStore.open({
    path: paths.eventDatabase,
    projectId: (await loadProjectManifest(root)).projectId,
    writableEventSchemaVersion: 21,
  });
  opened.push(events);
  const storage: ProjectStorage = {
    manifest: await loadProjectManifest(root),
    paths,
    events,
    artifacts: await FileSystemCas.open(paths.cas),
    writableEventSchemaVersion: 21,
    close: async () => {},
  };
  return { root, storage, before, after };
}

/** Queues one agent turn whose transcript holds `reply`, read back from its verified range. */
async function queueTurn(root: string, before: string, after: string, reply: string) {
  const directory = resolve(claudeHome, "projects", "fixture");
  await mkdir(directory, { recursive: true });
  const transcript = resolve(directory, `${sha256(reply).slice(7, 19)}.jsonl`);
  await writeFile(transcript, "");
  const start = await terminalTranscriptPosition("claude", transcript);
  const lines = [
    {
      type: "user",
      uuid: "u1",
      sessionId: "session",
      message: { role: "user", content: "Add the parser." },
    },
    {
      type: "assistant",
      uuid: "a1",
      sessionId: "session",
      message: { role: "assistant", content: [{ type: "text", text: reply }] },
    },
  ];
  await appendFile(transcript, lines.map((line) => `${JSON.stringify(line)}\n`).join(""));
  const end = await terminalTranscriptPosition("claude", transcript);
  expect(start).not.toBeNull();
  const contextEventId = `evt_${sha256(reply).slice(7, 31)}`;
  expect(
    await enqueueAgentMemoryTurn(root, {
      agentId,
      workspaceId: `wsp_${"b".repeat(24)}`,
      provider: "claude",
      providerSessionDigest: sha256("claude\0session"),
      contextEventId,
      start,
      end,
      startedAt: new Date(now.getTime() - 120_000).toISOString(),
      enqueuedAt: new Date(now.getTime() - 60_000).toISOString(),
      revisionBefore: before,
      revisionAfter: after,
    }),
  ).toBe(true);
  return contextEventId;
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

const openStore = (storage: ProjectStorage) => async () => ({ ...storage, close: async () => {} });

/** Each step's outcome is kept in these tests; one that is not fails the test. */
const unkept = (step: string, why: string) => {
  throw new Error(`${step} was not kept: ${why}`);
};

describe("agent memory upkeep in the resident (ADR-0693, ADR-0701)", () => {
  it("reads every queued turn in one cycle with no AI call, and writes no entry from it", async () => {
    const { root, storage, before, after } = await project();
    for (const reply of ["Added the parser.", "Fixed the parser.", "Renamed the parser."])
      await queueTurn(root, before, after, reply);
    expect(
      await runAgentMemoryCycle(context(storage), { openStore: openStore(storage), unkept }),
    ).toMatchObject({ status: "completed", read: 3, unreadable: 0 });
    expect(governed).not.toHaveBeenCalled();
    expect((await listAgentMemoryTurns(root, now)).turns).toEqual([]);
    expect((await readAgentMemory(storage, null)).entries).toEqual([]);
  });

  it("does nothing before the writer selects schema 21", async () => {
    const { storage } = await project();
    expect(
      await runAgentMemoryCycle(context(storage), {
        openStore: async () => ({
          ...storage,
          writableEventSchemaVersion: 20,
          close: async () => {},
        }),
        unkept,
      }),
    ).toEqual({ status: "unavailable" });
  });

  it("runs the subject origin backfill, and says why when it could not finish (#1381)", async () => {
    const { storage } = await project();
    await recordAgentMemory(storage, {
      entry: {
        schemaVersion: 1,
        agentId,
        workspaceId: null,
        subject: "src",
        kind: "decision",
        text: "A lesson written before Lervo recorded who named a subject.",
        scope: { paths: ["src/parser.ts"], actions: [] },
        source: { origin: "agent_record", sessionDigest: null, workDigest: null, evidence: [] },
        anchors: [],
        closesOn: [],
        level: "agent",
        recordedAt: "2026-12-01T10:00:00.000Z",
      },
      checkEvidence: async () => ({ verdict: "verified" }),
    });
    // The check against the owner rules waits for its share; this test is not about it.
    governed.mockResolvedValue({ status: "deferred" } as Awaited<
      ReturnType<typeof runGovernedCaptureCall>
    >);
    vi.mocked(backfillSubjectOrigins).mockClear();
    vi.mocked(backfillSubjectOrigins).mockRejectedValueOnce(new Error("store unreadable"));
    expect(
      await runAgentMemoryCycle(context(storage), { openStore: openStore(storage), unkept }),
    ).toMatchObject({
      status: "completed",
      subjectOrigins: 0,
      subjectOriginsFailure: "Error: store unreadable",
    });
    expect(await readAgentMemoryStepFailures(storage.paths.repositoryRoot)).toEqual([
      expect.objectContaining({ step: "origins", code: "Error: store unreadable", failures: 1 }),
    ]);
    // The next cycle runs it again and marks the lesson; the one after has nothing to do.
    expect(
      await runAgentMemoryCycle(context(storage), { openStore: openStore(storage), unkept }),
    ).toMatchObject({ status: "completed", subjectOrigins: 1, subjectOriginsFailure: null });
    expect((await readAgentMemory(storage, agentId)).entries[0]!.entry.subjectFrom).toBe("paths");
    expect(
      await runAgentMemoryCycle(context(storage), { openStore: openStore(storage), unkept }),
    ).toEqual({
      status: "idle",
    });
    expect(backfillSubjectOrigins).toHaveBeenCalledTimes(3);
    // The failure was kept as the origins step, and the backfill that finished removed it.
    expect(await readAgentMemoryStepFailures(storage.paths.repositoryRoot)).toEqual([]);
  });

  it("gives older lessons their files, and keeps a failure of it as its own step (ADR-1074)", async () => {
    const { root, storage } = await project();
    vi.mocked(backfillLessonFiles)
      .mockRejectedValueOnce(new Error("store unreadable"))
      .mockResolvedValueOnce({ status: "completed", changed: 3, kept: 0, version: 9 });
    const cycle = () =>
      runAgentMemoryCycle(context(storage), { openStore: openStore(storage), unkept });
    await cycle();
    expect(await readAgentMemoryStepFailures(root)).toEqual([
      expect.objectContaining({ step: "lesson_files", code: "store unreadable" }),
    ]);
    expect(await cycle()).toMatchObject({ lessonFiles: 3 });
    expect(await readAgentMemoryStepFailures(root)).toEqual([]);
  });

  it("keeps a pushed commit's failed check, and says when the checks cannot be read (ADR-0896)", async () => {
    const { root, storage, after } = await project();
    const agent = { agentId, workspaceId: `wsp_${"b".repeat(24)}` };
    // A day old: read as it is, whatever its branch did since.
    const at = new Date(now.getTime() - 25 * 3_600_000);
    await keepPushedHeads(root, {
      agent,
      heads: [{ commit: after, ref: "refs/heads/work" }],
      at,
    });
    const checks = vi
      .fn()
      .mockRejectedValueOnce(new Error("forge unreadable"))
      .mockResolvedValueOnce([
        {
          id: "1",
          group: "1",
          name: "Test",
          report: false,
          outcome: "failed",
          startedAt: at.toISOString(),
          completedAt: at.toISOString(),
        },
      ]);
    const forge = { checks, reason: async () => "parser.ts:1 is wrong" };
    const cycle = (time: Date) =>
      runAgentMemoryCycle(
        { ...context(storage), now: () => time },
        { openStore: openStore(storage), forge, unkept },
      );
    expect(await cycle(now)).toEqual({ status: "idle" });
    expect(await readAgentMemoryStepFailures(root)).toEqual([
      expect.objectContaining({
        step: "failed_checks",
        code: expect.stringContaining("forge unreadable") as string,
      }),
    ]);
    expect(await cycle(new Date(now.getTime() + 2 * 3_600_000))).toMatchObject({ failedChecks: 1 });
    expect(await readAgentMemoryStepFailures(root)).toEqual([]);
    expect(JSON.stringify((await readAgentMemory(storage, agentId)).entries)).toContain(
      "parser.ts:1 is wrong",
    );
  });

  it("starts no read of a pushed commit's checks once the reads took the cycle's minute", async () => {
    const { root, storage, before, after } = await project();
    await keepPushedHeads(root, {
      agent: { agentId, workspaceId: null },
      heads: [before, after].map((commit) => ({ commit, ref: "refs/heads/work" })),
      at: new Date(now.getTime() - 25 * 3_600_000),
    });
    const real = performance.now.bind(performance);
    let passed = 0;
    const time = vi.spyOn(performance, "now").mockImplementation(() => real() + passed);
    const checks = vi.fn(async () => {
      passed += 61_000;
      return [];
    });
    try {
      await runAgentMemoryCycle(context(storage), {
        openStore: openStore(storage),
        forge: { checks, reason: async () => null },
        unkept,
      });
    } finally {
      time.mockRestore();
    }
    expect(checks).toHaveBeenCalledExactlyOnceWith(before);
  });

  it("keeps a rise that throws where it is seen, and clears it once a rise runs", async () => {
    const { storage } = await project();
    const root = storage.paths.repositoryRoot;
    vi.mocked(riseAgentMemory)
      .mockRejectedValueOnce(new Error("roles unreadable"))
      .mockResolvedValueOnce({ rose: 0, offered: 0, deferred: false });
    expect(
      await runAgentMemoryCycle(context(storage), { openStore: openStore(storage), unkept }),
    ).toMatchObject({ status: "idle" });
    expect(await readAgentMemoryStepFailures(root)).toEqual([
      expect.objectContaining({ step: "rise", code: "roles unreadable", failures: 1 }),
    ]);
    await runAgentMemoryCycle(context(storage), { openStore: openStore(storage), unkept });
    expect(await readAgentMemoryStepFailures(root)).toEqual([]);
  });

  it("tells every step of its own whose outcome the record cannot keep", async () => {
    const { storage } = await project();
    const state = storage.paths.knowledgeState;
    await mkdir(resolve(state, "agent-memory"), { recursive: true });
    // It does not read, and a file stands where it would be moved, so nothing can replace it.
    await writeFile(resolve(state, "agent-memory/steps.json"), "{");
    await writeFile(resolve(state, "set-aside"), "");
    const told: string[] = [];
    await runAgentMemoryCycle(context(storage), {
      openStore: openStore(storage),
      unkept: (step) => void told.push(step),
    });
    expect(told).toEqual(expect.arrayContaining(["origins", "unused", "failed_checks", "rise"]));
  });

  it("runs a rise where no coordination home exists, and clears its failure", async () => {
    const { storage } = await project();
    const root = storage.paths.repositoryRoot;
    expect(await inspectRepositoryCoordinationHome(root)).toBeNull();
    vi.mocked(riseAgentMemory).mockRejectedValueOnce(
      new Error("Existing coordination directory could not be inspected."),
    );
    await runAgentMemoryCycle(context(storage), { openStore: openStore(storage), unkept });
    expect(await readAgentMemoryStepFailures(root)).toEqual([
      expect.objectContaining({ step: "rise", failures: 1 }),
    ]);
    // The real rise reads the team read-only: no home means no agents, not a failure.
    vi.mocked(listAgents).mockClear();
    await runAgentMemoryCycle(context(storage), { openStore: openStore(storage), unkept });
    expect(listAgents).toHaveBeenCalledWith(root, { readOnly: true });
    expect(await readAgentMemoryStepFailures(root)).toEqual([]);
    expect(await inspectRepositoryCoordinationHome(root)).toBeNull();
  });

  // Settling a turn runs outside the cycle's own steps, after the subject origin backfill. A throw
  // from it is kept as the cycle, stops what follows it, and leaves the backfill's own record as the
  // backfill left it (Bora, #1432).
  it("keeps a throw after the origin backfill as the cycle, and the backfill's record as it ran", async () => {
    const { root, storage, before, after } = await project();
    const upkeep = () =>
      runAgentMemoryStep({
        root,
        step: "cycle",
        now,
        unkept,
        run: () => runAgentMemoryCycle(context(storage), { openStore: openStore(storage), unkept }),
      });
    vi.mocked(backfillSubjectOrigins).mockRejectedValueOnce(new Error("store unreadable"));
    await upkeep();
    expect(await readAgentMemoryStepFailures(root)).toEqual([
      expect.objectContaining({ step: "origins", failures: 1 }),
    ]);
    // The backfill runs through and clears its record; settling the turn throws after it, and the
    // turn stays queued.
    vi.mocked(riseAgentMemory).mockClear();
    await queueTurn(root, before, after, "Added the parser.");
    vi.mocked(settleTurnEffects).mockRejectedValueOnce(new Error("feedback unreadable"));
    expect(await upkeep()).toBeUndefined();
    expect(await readAgentMemoryStepFailures(root)).toEqual([
      expect.objectContaining({ step: "cycle", code: "feedback unreadable", failures: 1 }),
    ]);
    expect(riseAgentMemory).not.toHaveBeenCalled();
    expect((await listAgentMemoryTurns(root, now)).turns).toHaveLength(1);
    expect(await upkeep()).toMatchObject({ status: "completed", read: 1 });
    expect(await readAgentMemoryStepFailures(root)).toEqual([]);
  });
});

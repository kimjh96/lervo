import { execFile } from "node:child_process";
import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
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
import { sha256, type AgentMemoryEntry } from "@lervo/repository-knowledge";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { runAgentMemoryCycle } from "../src/agent-memory-capture.js";
import { enqueueAgentMemoryTurn, listAgentMemoryTurns } from "../src/agent-memory-queue.js";
import { readAgentMemory, recordAgentMemory } from "../src/agent-memory-store.js";
import { runGovernedCaptureCall } from "../src/instruction-capture-assessment.js";
import { terminalTranscriptPosition } from "../src/terminal-skill-queue.js";

vi.mock("../src/instruction-capture-assessment.js", () => ({ runGovernedCaptureCall: vi.fn() }));
const governed = vi.mocked(runGovernedCaptureCall);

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

function answer(byStage: Record<string, unknown>) {
  governed.mockImplementation(async (input) => {
    const value = byStage[input.call.stage];
    if (value === undefined) return { status: "failed" };
    if (value === "deferred") return { status: "deferred", reason: "knowledge_provider_paused" };
    return { status: "assessed", provider: "claude", value, usage: null };
  });
}

describe("agent memory capture in the resident (ADR-0693)", () => {
  it("writes only what the independent check agrees with, on evidence from the turn", async () => {
    const { root, storage, before, after } = await project();
    const contextEventId = await queueTurn(root, before, after, `Committed ${after.slice(0, 9)}.`);
    answer({
      agent_memory_capture: {
        schemaVersion: 1,
        entries: [
          {
            kind: "result",
            subject: "parser/first",
            text: "Added the parser in its own commit.",
            evidence: [`commit:${after}`],
            anchors: [],
          },
          {
            kind: "decision",
            subject: "parser/style",
            text: "Parsers return numbers.",
            evidence: [],
            anchors: [],
          },
        ],
      },
      agent_memory_cross_check: {
        schemaVersion: 1,
        verdicts: [
          { index: 0, verdict: "agree", reasonIds: [] },
          { index: 1, verdict: "disagree", reasonIds: ["not.stated"] },
        ],
      },
    });
    const result = await runAgentMemoryCycle(context(storage), { openStore: openStore(storage) });
    expect(result).toMatchObject({ status: "completed", captured: 1, held: 0 });
    // The capture request carried the turn's own commit as evidence.
    const request = await governed.mock.calls[0]![0].request();
    expect(request).toMatchObject({
      untrustedPrompt: "Add the parser.",
      turnEvidence: { commits: [`commit:${after}`] },
    });
    const entries = (await readAgentMemory(storage, agentId)).entries;
    expect(entries.map((stored) => stored.entry.subject)).toEqual(["parser/first"]);
    expect(entries[0]?.entry).toMatchObject({
      kind: "result",
      workspaceId: `wsp_${"b".repeat(24)}`,
      source: {
        origin: "turn_capture",
        workDigest: sha256(contextEventId),
        evidence: [{ kind: "commit", sha: after }],
      },
    });
    expect((await listAgentMemoryTurns(root, now)).turns).toEqual([]);
  });

  it("writes nothing for a turn that produced nothing", async () => {
    const { root, storage, before, after } = await project();
    await queueTurn(root, before, after, "Looked at the parser.");
    answer({ agent_memory_capture: { schemaVersion: 1, entries: [] } });
    expect(
      await runAgentMemoryCycle(context(storage), { openStore: openStore(storage) }),
    ).toMatchObject({ status: "completed", captured: 0, held: 0 });
    expect(governed).toHaveBeenCalledTimes(1);
    expect((await readAgentMemory(storage, null)).entries).toEqual([]);
  });

  const proposes = (entry: Record<string, unknown>) =>
    answer({
      agent_memory_capture: { schemaVersion: 1, entries: [entry] },
      agent_memory_cross_check: {
        schemaVersion: 1,
        verdicts: [{ index: 0, verdict: "agree", reasonIds: [] }],
      },
    });
  const decision = (text: string) => ({
    kind: "decision",
    subject: "parser/style",
    text,
    evidence: [],
    anchors: [],
  });
  const held = (fields: Partial<AgentMemoryEntry> = {}): AgentMemoryEntry => ({
    schemaVersion: 1,
    agentId,
    workspaceId: null,
    subject: "parser/style",
    kind: "decision",
    text: "Parsers return strings.",
    scope: { paths: [], actions: [] },
    source: { origin: "agent_record", sessionDigest: null, workDigest: null, evidence: [] },
    anchors: [],
    closesOn: [],
    waitsOn: null,
    level: "agent",
    recordedAt: now.toISOString(),
    ...fields,
  });
  const verified = async () => ({ verdict: "verified" as const });
  const at = (minutes: number) => new Date(now.getTime() + minutes * 60_000).toISOString();

  it.each([
    ["recorded by the agent after the turn", { recordedAt: at(-0.5) }],
    [
      "captured from a later turn, though written earlier",
      {
        recordedAt: at(-30),
        turnEndedAt: at(-0.5),
        source: {
          origin: "turn_capture" as const,
          sessionDigest: null,
          workDigest: null,
          evidence: [],
        },
      },
    ],
  ])("never lets an old turn replace an entry %s", async (_name, fields) => {
    const { root, storage, before, after } = await project();
    await recordAgentMemory(storage, { entry: held(fields), checkEvidence: verified });
    await queueTurn(root, before, after, "Parsers return numbers.");
    proposes(decision("Parsers return numbers."));
    expect(
      await runAgentMemoryCycle(context(storage), { openStore: openStore(storage) }),
    ).toMatchObject({ status: "completed", captured: 0, older: 1 });
    expect((await readAgentMemory(storage, agentId)).entries[0]?.entry.text).toBe(
      "Parsers return strings.",
    );
  });

  it("lets a later turn replace an older entry, also one rewritten since without a new word", async () => {
    const { root, storage, before, after } = await project();
    await recordAgentMemory(storage, {
      entry: held({
        recordedAt: at(-0.1),
        turnEndedAt: at(-60),
        source: { origin: "turn_capture", sessionDigest: null, workDigest: null, evidence: [] },
      }),
      checkEvidence: verified,
    });
    await queueTurn(root, before, after, "Parsers return numbers.");
    proposes(decision("Parsers return numbers."));
    expect(
      await runAgentMemoryCycle(context(storage), { openStore: openStore(storage) }),
    ).toMatchObject({ captured: 1, older: 0 });
    expect((await readAgentMemory(storage, agentId)).entries[0]?.entry).toMatchObject({
      text: "Parsers return numbers.",
      turnEndedAt: at(-1),
    });
  });

  it("never ends an open commitment with what it read from a turn", async () => {
    const { root, storage, before, after } = await project();
    const commitment = held({
      kind: "commitment",
      text: "Finish the parser.",
      recordedAt: at(-60),
    });
    await recordAgentMemory(storage, { entry: commitment, checkEvidence: verified });
    await queueTurn(root, before, after, "Finished the parser.");
    proposes({
      kind: "result",
      subject: "parser/style",
      text: "Finished the parser.",
      evidence: [`commit:${after}`],
      anchors: [],
    });
    expect(
      await runAgentMemoryCycle(context(storage), { openStore: openStore(storage) }),
    ).toMatchObject({ captured: 0 });
    expect((await readAgentMemory(storage, agentId)).entries[0]?.entry).toMatchObject({
      kind: "commitment",
      text: "Finish the parser.",
    });
  });

  it("holds a turn the provider deferred, and abandons one the check cannot settle", async () => {
    const { root, storage, before, after } = await project();
    await queueTurn(root, before, after, "Committed the parser.");
    answer({ agent_memory_capture: "deferred" });
    expect(
      await runAgentMemoryCycle(context(storage), { openStore: openStore(storage) }),
    ).toMatchObject({ held: 1 });
    expect((await listAgentMemoryTurns(root, now)).turns[0]?.held?.reason).toBe(
      "provider_deferred",
    );
    answer({
      agent_memory_capture: {
        schemaVersion: 1,
        entries: [
          {
            kind: "decision",
            subject: "parser/style",
            text: "Parsers return numbers.",
            evidence: [],
            anchors: [],
          },
        ],
      },
      agent_memory_cross_check: { schemaVersion: 1, verdicts: [] },
    });
    const outcomes = [];
    for (let cycle = 0; cycle < 3; cycle++)
      outcomes.push(await runAgentMemoryCycle(context(storage), { openStore: openStore(storage) }));
    // The deferral did not count: two holds for the check, then the third attempt abandons it.
    expect(outcomes.map((outcome) => "abandoned" in outcome && outcome.abandoned)).toEqual([
      0, 0, 1,
    ]);
    expect((await listAgentMemoryTurns(root, now)).turns).toEqual([]);
    expect((await readAgentMemory(storage, null)).entries).toEqual([]);
  });

  it("captures nothing before the writer selects schema 21", async () => {
    const { storage } = await project();
    expect(
      await runAgentMemoryCycle(context(storage), {
        openStore: async () => ({
          ...storage,
          writableEventSchemaVersion: 20,
          close: async () => {},
        }),
      }),
    ).toEqual({ status: "unavailable" });
  });
});

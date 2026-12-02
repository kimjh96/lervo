import { execFile } from "node:child_process";
import { appendFile, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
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
import { sha256 } from "@lervo/repository-knowledge";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { runAgentMemoryCycle } from "../src/agent-memory-capture.js";
import {
  AGENT_MEMORY_ABANDONED,
  enqueueAgentMemoryTurn,
  listAgentMemoryTurns,
} from "../src/agent-memory-queue.js";
import { readAgentMemory, recordAgentMemory } from "../src/agent-memory-store.js";
import { capturedWakes } from "../src/captured-commitment-wake.js";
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
async function queueTurn(
  root: string,
  before: string,
  after: string,
  reply: string,
  change: { agentId?: string; order?: number } = {},
) {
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
      agentId: change.agentId ?? agentId,
      workspaceId: `wsp_${"b".repeat(24)}`,
      provider: "claude",
      providerSessionDigest: sha256("claude\0session"),
      contextEventId,
      start,
      end,
      startedAt: new Date(now.getTime() - 120_000).toISOString(),
      enqueuedAt: new Date(now.getTime() - 60_000 + (change.order ?? 0)).toISOString(),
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

/** A commitment: unlike a decision, it is not checked against the owner rules with another call. */
const proposal = (turn: number) => ({
  turn,
  kind: "commitment",
  subject: "parser/merge",
  text: "Merge the parser.",
  evidence: [],
  anchors: [],
  closesOn: [],
  waitsOn: "",
});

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
            turn: 0,
            kind: "result",
            subject: "parser/first",
            text: "Added the parser in its own commit.",
            evidence: [`commit:${after}`],
            anchors: [],
            closesOn: [],
            waitsOn: "",
          },
          {
            turn: 0,
            kind: "decision",
            subject: "parser/style",
            text: "Parsers return numbers.",
            evidence: [],
            anchors: [],
            closesOn: [],
            waitsOn: "",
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
      turns: [
        { untrustedPrompt: "Add the parser.", turnEvidence: { commits: [`commit:${after}`] } },
      ],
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
    expect((await listAgentMemoryTurns(root)).turns).toEqual([]);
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

  it("starts a captured wait when its turn started, so an answer during the turn ends it", async () => {
    const { root, storage, before, after } = await project();
    await queueTurn(root, before, after, "I'll merge once Orin answers.");
    const orin = `agt_${"e".repeat(24)}`;
    answer({
      agent_memory_capture: {
        schemaVersion: 1,
        entries: [
          {
            turn: 0,
            kind: "commitment",
            subject: "parser/merge",
            text: "Merge the parser once Orin answers.",
            evidence: [],
            anchors: [],
            closesOn: [],
            waitsOn: `room_answered:${orin}`,
          },
        ],
      },
      agent_memory_cross_check: {
        schemaVersion: 1,
        verdicts: [{ index: 0, verdict: "agree", reasonIds: [] }],
      },
    });
    expect(
      await runAgentMemoryCycle(context(storage), { openStore: openStore(storage) }),
    ).toMatchObject({ status: "completed", captured: 1 });
    expect((await readAgentMemory(storage, agentId)).entries[0]?.entry.waitsOn).toEqual({
      event: "room_answered",
      anchor: null,
      fromAgentId: orin,
      conversationId: `wsp_${"b".repeat(24)}`,
      since: new Date(now.getTime() - 120_000).toISOString(),
    });
  });

  it("holds a turn the provider deferred, and abandons one the check cannot settle", async () => {
    const { root, storage, before, after } = await project();
    await queueTurn(root, before, after, "Committed the parser.");
    answer({ agent_memory_capture: "deferred" });
    expect(
      await runAgentMemoryCycle(context(storage), { openStore: openStore(storage) }),
    ).toMatchObject({ held: 1 });
    expect((await listAgentMemoryTurns(root)).turns[0]?.held?.reason).toBe("provider_deferred");
    answer({
      agent_memory_capture: {
        schemaVersion: 1,
        entries: [
          {
            turn: 0,
            kind: "decision",
            subject: "parser/style",
            text: "Parsers return numbers.",
            evidence: [],
            anchors: [],
            closesOn: [],
            waitsOn: "",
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
    expect((await listAgentMemoryTurns(root)).turns).toEqual([]);
    expect((await readAgentMemory(storage, null)).entries).toEqual([]);
  });

  it("keeps proposals while the check is deferred, then checks them without proposing again", async () => {
    const { root, storage, before, after } = await project();
    await queueTurn(root, before, after, "I will merge the parser.");
    const run = () => runAgentMemoryCycle(context(storage), { openStore: openStore(storage) });
    // The host admits one call now and the next a share interval later (ADR-0675).
    answer({
      agent_memory_capture: { schemaVersion: 1, entries: [proposal(0)] },
      agent_memory_cross_check: "deferred",
    });
    expect(await run()).toMatchObject({ captured: 0, held: 1, abandoned: 0 });
    governed.mockClear();
    answer({
      agent_memory_cross_check: {
        schemaVersion: 1,
        verdicts: [{ index: 0, verdict: "agree", reasonIds: [] }],
      },
    });
    expect(await run()).toMatchObject({ captured: 1, held: 0 });
    expect(governed.mock.calls.map(([call]) => call.call.stage)).toEqual([
      "agent_memory_cross_check",
    ]);
    expect((await listAgentMemoryTurns(root)).turns).toEqual([]);
  }, 30_000);

  it("reads one agent's turns in one call, and gives each turn only its own entries", async () => {
    const { root, storage, before, after } = await project();
    const other = `agt_${"d".repeat(24)}`;
    await queueTurn(root, before, after, "First.", { order: 1 });
    await queueTurn(root, before, after, "Elsewhere.", { order: 2, agentId: other });
    const second = await queueTurn(root, before, after, "Second.", { order: 3 });
    const requests: unknown[] = [];
    governed.mockImplementation(async (input) => {
      const request = await input.request();
      requests.push(request);
      const mine = JSON.stringify(request).includes("Second.");
      const value =
        input.call.stage === "agent_memory_capture"
          ? { schemaVersion: 1, entries: mine ? [proposal(1)] : [] }
          : { schemaVersion: 1, verdicts: [{ index: 0, verdict: "agree", reasonIds: [] }] };
      return { status: "assessed", provider: "claude", value, usage: null };
    });
    expect(
      await runAgentMemoryCycle(context(storage), { openStore: openStore(storage) }),
    ).toMatchObject({ captured: 1, held: 0 });
    // Two turns of one agent share a call, the check reads the turn with a proposal, and the other
    // agent's turn is never in the same call.
    expect(requests).toMatchObject([
      { turns: [{ untrustedReply: "First." }, { untrustedReply: "Second." }] },
      { turns: [{ untrustedReply: "Second." }], proposed: [{ index: 0, turn: 0 }] },
      { turns: [{ untrustedReply: "Elsewhere." }] },
    ]);
    expect(JSON.stringify(requests.slice(0, 2))).not.toContain("Elsewhere.");
    const entries = (await readAgentMemory(storage, null)).entries;
    expect(entries.map(({ entry }) => [entry.agentId, entry.source.workDigest])).toEqual([
      [agentId, sha256(second)],
    ]);
    expect((await listAgentMemoryTurns(root)).turns).toEqual([]);
  }, 30_000);

  it("never lets an older turn that waited replace what a newer one said", async () => {
    const { root, storage, before, after } = await project();
    for (let index = 1; index <= 17; index++)
      await queueTurn(root, before, after, `Said ${index}.`, { order: index });
    const other = `agt_${"d".repeat(24)}`;
    await queueTurn(root, before, after, "Elsewhere.", { order: 18, agentId: other });
    let calls = 0;
    governed.mockImplementation(async (input) => {
      calls += 1;
      if (calls === 1) return { status: "failed" };
      const request = (await input.request()) as unknown as {
        turns: { turn: number; untrustedReply: string }[];
        proposed?: { index: number }[];
      };
      const value =
        request.proposed === undefined
          ? {
              schemaVersion: 1,
              entries: request.turns.map(({ turn, untrustedReply }) => ({
                ...proposal(turn),
                text: untrustedReply,
              })),
            }
          : {
              schemaVersion: 1,
              verdicts: request.proposed.map(({ index }) => ({
                index,
                verdict: "agree",
                reasonIds: [],
              })),
            };
      return { status: "assessed", provider: "claude", value, usage: null };
    });
    const run = () => runAgentMemoryCycle(context(storage), { openStore: openStore(storage) });
    const said = async (agent: string) =>
      (await readAgentMemory(storage, agent)).entries.map(({ entry }) => entry.text);
    await run();
    // The agent whose call failed waits whole; another agent's turn went ahead.
    expect(await said(agentId)).toEqual([]);
    expect(await said(other)).toEqual(["Elsewhere."]);
    for (let cycle = 0; cycle < 12; cycle++) await run();
    expect((await listAgentMemoryTurns(root)).turns).toEqual([]);
    expect(await said(agentId)).toEqual(["Said 17."]);
  }, 60_000);

  it("reads a turn that makes its batch fail alone, so the others are not abandoned with it", async () => {
    const { root, storage, before, after } = await project();
    await queueTurn(root, before, after, "Breaks the answer.", { order: 1 });
    for (let index = 2; index <= 4; index++)
      await queueTurn(root, before, after, `Fine ${index}.`, { order: index });
    governed.mockImplementation(async (input) =>
      JSON.stringify(await input.request()).includes("Breaks the answer.")
        ? { status: "failed" }
        : {
            status: "assessed",
            provider: "claude",
            value: { schemaVersion: 1, entries: [] },
            usage: null,
          },
    );
    const totals = { abandoned: 0 };
    for (let cycle = 0; cycle < 8; cycle++) {
      const result = await runAgentMemoryCycle(context(storage), { openStore: openStore(storage) });
      if ("abandoned" in result) totals.abandoned += result.abandoned;
    }
    expect(totals).toEqual({ abandoned: 1 });
    expect((await listAgentMemoryTurns(root)).turns).toEqual([]);
    // Its record is kept apart, not deleted.
    expect(await readdir(resolve(root, AGENT_MEMORY_ABANDONED))).toHaveLength(1);
  }, 30_000);

  it("never lets a turn put back later replace a newer entry, even one rewritten since", async () => {
    const { root, storage, before, after } = await project();
    const run = () => runAgentMemoryCycle(context(storage), { openStore: openStore(storage) });
    const capture = async (reply: string, order: number) => {
      answer({
        agent_memory_capture: {
          schemaVersion: 1,
          entries: [{ ...proposal(0), text: reply }],
        },
        agent_memory_cross_check: {
          schemaVersion: 1,
          verdicts: [{ index: 0, verdict: "agree", reasonIds: [] }],
        },
      });
      await queueTurn(root, before, after, reply, { order });
      return run();
    };
    const text = async () =>
      (await readAgentMemory(storage, agentId)).entries.map(({ entry }) => entry.text);
    await capture("Newer.", 10_000);
    expect(await capture("Older.", 5_000)).toMatchObject({ captured: 0, older: 1 });
    expect(await text()).toEqual(["Newer."]);
    expect((await listAgentMemoryTurns(root)).turns).toEqual([]);
    // A rewrite that keeps the content moves only the record's time, so a newer turn still lands.
    const [stored] = (await readAgentMemory(storage, agentId)).entries;
    await recordAgentMemory(storage, {
      entry: {
        ...stored!.entry,
        heldAgainstCanon: null,
        recordedAt: new Date(now.getTime() + 3_600_000).toISOString(),
      },
      checkEvidence: async () => ({ verdict: "verified" }),
      expectedContentHash: stored!.contentHash,
    });
    await capture("Newest.", 20_000);
    expect(await text()).toEqual(["Newest."]);
  }, 60_000);

  it("wakes no one for a promise whose turn ended over a day ago, and opens only one that closes itself", async () => {
    const { root, storage, before, after } = await project();
    const day = 24 * 3_600_000;
    const capture = async (change: object, order: number) => {
      answer({
        agent_memory_capture: { schemaVersion: 1, entries: [{ ...proposal(0), ...change }] },
        agent_memory_cross_check: {
          schemaVersion: 1,
          verdicts: [{ index: 0, verdict: "agree", reasonIds: [] }],
        },
      });
      await queueTurn(root, before, after, JSON.stringify(change), { order });
      return runAgentMemoryCycle(context(storage), { openStore: openStore(storage) });
    };
    const plan = `plan:pli_${"a".repeat(24)}`;
    const room = `room_answered:agt_${"e".repeat(24)}`;
    expect(await capture({ subject: "parser/old" }, -day)).toMatchObject({
      captured: 0,
      oldPromises: 1,
    });
    expect(await capture({ subject: "parser/waits", waitsOn: room }, -day)).toMatchObject({
      captured: 0,
      oldPromises: 1,
    });
    // Nothing but a promise is left out for its age, and a promise its anchor closes is kept.
    expect(await capture({ subject: "parser/style", kind: "decision" }, -day)).toMatchObject({
      captured: 1,
      oldPromises: 0,
    });
    expect(await capture({ subject: "parser/closes", closesOn: [plan] }, -day)).toMatchObject({
      captured: 1,
      oldPromises: 0,
    });
    expect(await capture({ subject: "parser/new" }, 0)).toMatchObject({ captured: 1 });
    const wakes = await capturedWakes(storage, new Set(), now);
    expect(wakes).toMatchObject({ status: "read", waking: [{ subject: "parser/new" }] });
  }, 60_000);

  it("compares a turn with its agent's own entry, not with a lesson that rose from it", async () => {
    const { root, storage, before, after } = await project();
    const decided = { ...proposal(0), kind: "decision", subject: "parser/style" };
    const capture = async (text: string, order: number) => {
      answer({
        agent_memory_capture: { schemaVersion: 1, entries: [{ ...decided, text }] },
        agent_memory_cross_check: {
          schemaVersion: 1,
          verdicts: [{ index: 0, verdict: "agree", reasonIds: [] }],
        },
      });
      await queueTurn(root, before, after, text, { order });
      return runAgentMemoryCycle(context(storage), { openStore: openStore(storage) });
    };
    await capture("Parsers return numbers.", 1_000);
    const [own] = (await readAgentMemory(storage, agentId)).entries;
    const source = (letter: string) => `memory_${letter.repeat(24)}`;
    const at = new Date(now.getTime() + 60_000).toISOString();
    await recordAgentMemory(storage, {
      entry: {
        ...own!.entry,
        workspaceId: null,
        source: { origin: "rise", sessionDigest: null, workDigest: null, evidence: [] },
        level: "repository",
        rise: { role: null, sources: [source("1"), source("2")], shape: "fact", at },
        recordedAt: at,
      },
      checkEvidence: async () => ({ verdict: "verified" }),
    });
    expect(await capture("Parsers return strings.", 2_000)).toMatchObject({
      captured: 1,
      older: 0,
    });
    const texts = (await readAgentMemory(storage, agentId)).entries
      .filter(({ entry }) => entry.level === "agent")
      .map(({ entry }) => entry.text);
    expect(texts).toEqual(["Parsers return strings."]);
  }, 60_000);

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

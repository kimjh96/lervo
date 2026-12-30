import { execFile } from "node:child_process";
import { readFile, stat, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";

import { readAgentRoleId } from "@lervo/agent-workforce";
import {
  knowledgeStoreDirectoryOf,
  openKnowledgeStoreStorage,
  openProjectStorage,
} from "@lervo/project-storage";
import { sha256, type AgentMemoryEntry } from "@lervo/repository-knowledge";
import {
  readAgentMemory,
  readDeliverableKnowledgeRules,
  readKnowledgeRuleSetDigest,
  recallAgentMemory,
  recordAgentMemory,
  recordKnowledgeDelivery,
} from "@lervo/repository-knowledge-runtime";
import { KNOWLEDGE_EVENT_ITEM_LIMIT } from "@lervo/schemas";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { runAgentCommand } from "../src/agent-command.js";
import { runAgentMemoryCommand } from "../src/agent-memory-command.js";
import { runAgentMemoryReadCommand } from "../src/agent-memory-read-command.js";
import { hostedLaunchRecordsPath, recordHostedLaunch } from "../src/hosted-launch-records.js";
import { agentMemoryUnattributedAttentionItems } from "../src/agent-memory-unattributed-attention.js";
import { readAgentMemoryUnattributed } from "../src/memory-session-agent.js";
import { roomSections } from "../src/room-context.js";
import { sessionWorkPaths } from "../src/session-work-paths.js";
import { runTerminalHookCommand } from "../src/terminal-hook-command.js";
import { DisabledTerminalStageObservation } from "../src/terminal-stage-observation.js";
import { deliverTerminalKnowledge } from "../src/terminal-knowledge-delivery.js";
import { readTerminalKnowledgeSession } from "../src/terminal-knowledge-session.js";
import { deliverPromptMemory, readSessionMemory } from "../src/terminal-memory-delivery.js";
import { sessionOpenTerminalTurn } from "../src/terminal-open-turns.js";
import type { MemorySelectionMeter } from "../src/terminal-memory-meter.js";
import {
  commitFile,
  deliveries,
  hook,
  io,
  pathRule,
  repository,
  sessionStart,
  tool,
} from "./knowledge-delivery-fixture.js";

// The room block needs a whole registered room; these tests only check whether it is asked for.
vi.mock("../src/room-context.js", async (original) => ({
  ...(await original<typeof import("../src/room-context.js")>()),
  roomSections: vi.fn(async () => null),
}));

// Memory's check against canon needs only the rule set's digest; which read it asks for is
// counted here (pli_34cf6939).
vi.mock("@lervo/repository-knowledge-runtime", async (original) => {
  const actual = await original<typeof import("@lervo/repository-knowledge-runtime")>();
  return {
    ...actual,
    readDeliverableKnowledgeRules: vi.fn(actual.readDeliverableKnowledgeRules),
    readKnowledgeRuleSetDigest: vi.fn(actual.readKnowledgeRuleSetDigest),
    // A delivery's record can fail; a test makes it (pli_dcd2902f).
    recordKnowledgeDelivery: vi.fn(actual.recordKnowledgeDelivery),
    // A recall can miss texts; a test makes it.
    recallAgentMemory: vi.fn(actual.recallAgentMemory),
  };
});

// What a call opens beside the knowledge store to select memory is counted here (pli_34cf6939).
vi.mock("@lervo/project-storage", async (original) => {
  const actual = await original<typeof import("@lervo/project-storage")>();
  return { ...actual, openProjectStorage: vi.fn(actual.openProjectStorage) };
});
vi.mock("@lervo/agent-workforce", async (original) => {
  const actual = await original<typeof import("@lervo/agent-workforce")>();
  return { ...actual, readAgentRoleId: vi.fn(actual.readAgentRoleId) };
});

// The files a session's work touches are read only at session start (Bora, #1241); counted here.
vi.mock("../src/session-work-paths.js", async (original) => {
  const actual = await original<typeof import("../src/session-work-paths.js")>();
  return { ...actual, sessionWorkPaths: vi.fn(actual.sessionWorkPaths) };
});

// ADR-0693: an agent's own memory through the same hooks as owner rules.
/** The agent each repository hires; only a registered agent records its memory. */
let agentId = "";
const here = `wsp_${"d".repeat(24)}`;
/** The user state directory holding the hosted launch record of the agent's session. */
let stateDirectory = "";
const sessionId = "0f8a2c1e-9b7d-4e3f-8a6b-5c4d3e2f1a0b";
// The test runs as the owner, not as whichever agent session runs the suite.
beforeEach(() => {
  for (const name of ["LERVO_AGENT_ID", "LERVO_CONVERSATION_ID", "CLAUDE_CODE_SESSION_ID"])
    vi.stubEnv(name, "");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.mocked(roomSections).mockClear();
});

/** Records the hosted launch of an agent's Claude session; only that session uses its memory. */
async function launchSession(
  session = sessionId,
  agent = agentId,
  provider: "claude" | "codex" = "claude",
): Promise<void> {
  // The fixture's own user state directory, which its hooks and the knowledge store read too.
  stateDirectory = process.env.LERVO_USER_STATE_DIRECTORY!;
  await recordHostedLaunch(hostedLaunchRecordsPath(sessionEnvironment()), {
    schemaVersion: 1,
    workspaceId: here,
    sessionId: session,
    provider,
    projectId: "prj_agentmemory01",
    branch: "lervo/agent-memory",
    conversationMode: "native",
    argumentDigest: `sha256:${"0".repeat(64)}`,
    settingsDigest: null,
    mcpConfigDigest: null,
    preparedAt: new Date().toISOString(),
    agentId: agent,
  });
}

/** The hooks' own session in the fixture, which the agent's launch record may name. */
const hookSession = "session-1";
const other = `agt_${"e".repeat(24)}`;

/**
 * Hooks run as a served hook does: with the context server's environment, which names the agent
 * that started the server, or none, and never the session's own agent.
 */
function servedBy(agent: string | null): void {
  vi.stubEnv("LERVO_AGENT_ID", agent ?? "");
  vi.stubEnv("LERVO_CONVERSATION_ID", "");
}

/** The environment of the agent's hosted Claude session. */
const sessionEnvironment = (): Record<string, string> => ({
  LERVO_AGENT_ID: agentId,
  LERVO_CONVERSATION_ID: here,
  LERVO_USER_STATE_DIRECTORY: stateDirectory,
  CLAUDE_CODE_SESSION_ID: sessionId,
});

/** The knowledge store's last sequence, and that of its latest prompt delivery. */
async function storeSeqs(root: string): Promise<{ latest: number; promptDelivery?: number }> {
  const store = await openKnowledgeStoreStorage(root);
  try {
    const prompt = store.events
      .list({ afterSeq: 0, limit: 1000, types: ["knowledge.delivery.recorded"] })
      .filter((event) => (event.payload as { trigger?: unknown }).trigger === "prompt")
      .at(-1);
    return {
      latest: store.events.latestSeq!() ?? 0,
      ...(prompt === undefined ? {} : { promptDelivery: prompt.seq }),
    };
  } finally {
    await store.close();
  }
}

async function remember(root: string, args: string[]) {
  const output = io(root);
  expect(
    await runAgentMemoryCommand(["record", ...args], output.value, sessionEnvironment()),
    output.stderr.join(""),
  ).toBe(0);
}

async function agentRepository(schema: 21 | 24 | 34 = 21) {
  const root = await repository(schema);
  const hired = io(root);
  expect(
    await runAgentCommand(["hire", "--role", "developer", "--write", "--json"], hired.value),
    hired.stderr.join(""),
  ).toBe(0);
  agentId = (JSON.parse(hired.stdout.join("")) as { agentId: string }).agentId;
  await launchSession();
  await remember(root, [
    "--kind",
    "decision",
    "--subject",
    "apps/layout",
    "--text",
    "Keep one command per module under apps.",
    "--path",
    "apps/",
  ]);
  // A writer at schema 22 or later keeps commitments as work records, not memory.
  if (schema >= 22) return root;
  await remember(root, [
    "--kind",
    "commitment",
    "--subject",
    "review/888",
    "--text",
    "Ask Orin to review the schema pull request.",
    "--anchor",
    "pr:o/r#888",
    "--closes-on",
    "tag:v0.78.0",
  ]);
  return root;
}

/** Records `count` more decisions for the agent, as an agent with long accumulated memory has. */
async function rememberMany(root: string, count: number): Promise<void> {
  const storage = await openKnowledgeStoreStorage(root);
  try {
    const [template] = (await readAgentMemory(storage, agentId)).entries;
    for (let index = 0; index < count; index += 1)
      await recordAgentMemory(storage, {
        entry: {
          ...template!.entry,
          kind: "decision",
          subject: `area/topic-${index}`,
          text: `Decision ${index} for later work.`,
          scope: { paths: [], actions: [] },
          anchors: [],
          closesOn: [],
          recordedAt: new Date(Date.now() + index).toISOString(),
        },
        checkEvidence: async () => ({ verdict: "verified" }),
      });
  } finally {
    await storage.close();
  }
}

/** A session that read under apps holds the path rule as delivered, as before a compaction. */
async function deliveredBeforeCompaction(root: string): Promise<void> {
  await sessionStart(root, "startup");
  await tool(root, "Read", { file_path: resolve(root, "apps/a.ts") });
  const before = await readTerminalKnowledgeSession(root, "claude", hookSession);
  expect(before.delivered[pathRule]).toBeDefined();
}

describe("agent memory through terminal hooks (ADR-0693)", () => {
  it("starts again after compaction with more memory than one record names, and records it (pli_dcd2902f)", async () => {
    const root = await agentRepository(24);
    await rememberMany(root, KNOWLEDGE_EVENT_ITEM_LIMIT + 44);
    await launchSession(hookSession);
    servedBy(null);
    await deliveredBeforeCompaction(root);
    const start = (await sessionStart(root, "compact")).hookSpecificOutput!.additionalContext!;
    expect(start).toMatch(/Lervo knowledge v\d+ \(sha256:/u);
    expect(start).toContain("Your memory (non-canonical");
    const recorded = (await deliveries(root)).filter(
      (delivery) => delivery.trigger === "session_start",
    );
    expect(recorded).toHaveLength(2);
    expect(recorded[1]!.selectedMemoryIds).toHaveLength(KNOWLEDGE_EVENT_ITEM_LIMIT);
    // The compaction emptied the delivered set, so the next read brings the path rule again.
    const after = await readTerminalKnowledgeSession(root, "claude", hookSession);
    expect(after.delivered[pathRule]).toBeUndefined();
  });

  it("brings a folder's lesson again after compaction with a write there, not with a look (ADR-1074)", async () => {
    const root = await agentRepository(34);
    await launchSession(hookSession);
    servedBy(null);
    const lesson = "Keep one command per module under apps.";
    const file = resolve(root, "apps/a.ts");
    await sessionStart(root, "startup");
    // The start has room for the text, so the session holds it before any read.
    const atStart = await readTerminalKnowledgeSession(root, "claude", hookSession);
    const given = Object.keys(atStart.delivered).filter((id) => id.startsWith("memory_"));
    expect(given).toHaveLength(1);
    // A start gives the newest lessons by itself; without room for it, the next look is the first.
    await rememberMany(root, 20);
    await sessionStart(root, "compact");
    const emptied = await readTerminalKnowledgeSession(root, "claude", hookSession);
    expect(emptied.delivered[given[0]!]).toBeUndefined();
    expect(emptied.memoryGivenBefore).toMatchObject({ [given[0]!]: atStart.delivered[given[0]!] });
    const said = async (name: string) =>
      (await tool(root, name, { file_path: file })).hookSpecificOutput?.additionalContext ?? "";
    expect(await said("Read")).not.toContain(lesson);
    expect(await said("Edit")).toContain(lesson);
    expect(await said("Edit")).not.toContain(lesson);
  });

  it("brings a folder's lesson again when a look finds a file a command wrote there (ADR-1074)", async () => {
    const root = await agentRepository(34);
    await launchSession(hookSession);
    servedBy(null);
    const lesson = "Keep one command per module under apps.";
    const said = async (name: string, input: Record<string, unknown>) =>
      (await tool(root, name, input)).hookSpecificOutput?.additionalContext ?? "";
    await sessionStart(root, "startup");
    await rememberMany(root, 20);
    await sessionStart(root, "compact");
    // A command that may write and then commits leaves its files to the next call's look.
    const commit = { command: "python3 make.py && git commit -am made" };
    // The first try brings the rule for commits; the second runs.
    await said("Bash", commit);
    await said("Bash", commit);
    await writeFile(resolve(root, "apps/made.ts"), "export {};\n");
    expect(await said("Read", { file_path: resolve(root, "notes.md") })).toContain(lesson);
  });

  // A session that holds the lesson from its start, whose memory outgrew it at a compaction, and
  // whose command then wrote a file the lesson is on, long enough ago for the next look.
  async function commandWroteUnderApps() {
    const root = await agentRepository(34);
    await launchSession(hookSession);
    servedBy(null);
    await sessionStart(root, "startup");
    await rememberMany(root, 20);
    await sessionStart(root, "compact");
    const call = async (name: string, input: Record<string, unknown>) => {
      const answer = (await tool(root, name, input)).hookSpecificOutput;
      const said = `${answer?.permissionDecisionReason ?? ""}${answer?.additionalContext ?? ""}`;
      return {
        denied: answer?.permissionDecision === "deny",
        rule: said.includes("Split CLI modules"),
        lesson: said.includes("Keep one command per module under apps."),
      };
    };
    await call("Bash", { command: "python3 make.py" });
    await writeFile(resolve(root, "apps/made.ts"), "export {};\n");
    return call;
  }

  it("brings a written file's lesson on the first call allowed after a held one (ADR-1074)", async () => {
    const call = await commandWroteUnderApps();
    const commit = { command: "git add -A && git commit -m made" };
    // The commit's own rule holds it first; the file's rule and lesson are still to come.
    expect(await call("Bash", commit)).toEqual({ denied: true, rule: false, lesson: false });
    // Another call than the held one runs next, and is not held for the file (ADR-1136).
    const land = { command: "sh land.sh" };
    expect(await call("Bash", land)).toEqual({ denied: false, rule: true, lesson: true });
    expect(await call("Bash", land)).toEqual({ denied: false, rule: false, lesson: false });
  });

  it("keeps a written file's lesson off a held commit, and brings it when the commit runs (ADR-1074)", async () => {
    const call = await commandWroteUnderApps();
    const commit = { command: "git add -A && git commit -m made" };
    const answers = [];
    for (let at = 0; at < 4; at += 1) answers.push(await call("Bash", commit));
    expect(answers[0]!.denied).toBe(true);
    const allowed = answers.findIndex(({ denied }) => !denied);
    expect(answers.map(({ lesson }) => lesson)).toEqual(answers.map((_, at) => at === allowed));
  });

  it("keeps a compaction's reset when its record fails, and says the start could not deliver (pli_dcd2902f)", async () => {
    const root = await agentRepository(24);
    await launchSession(hookSession);
    servedBy(null);
    await deliveredBeforeCompaction(root);
    vi.mocked(recordKnowledgeDelivery).mockImplementationOnce(() => {
      throw new Error("record refused");
    });
    const start = (await sessionStart(root, "compact")).hookSpecificOutput!.additionalContext!;
    expect(start).toContain(
      "Lervo could not deliver knowledge at this start (unexpected_error). Read the owner rules now with `lervo knowledge rules` and `lervo knowledge rules show <rule-id>`.",
    );
    expect(start).not.toContain("Your memory (non-canonical");
    const after = await readTerminalKnowledgeSession(root, "claude", hookSession);
    expect(after.delivered[pathRule]).toBeUndefined();
    const read = await tool(root, "Read", { file_path: resolve(root, "apps/a.ts") });
    expect(read.hookSpecificOutput?.additionalContext).toContain("Split CLI modules");
  });

  it("starts an agent session with its entries' text, given once, and counts it (ADR-0726)", async () => {
    const root = await agentRepository();
    await launchSession(hookSession);
    // The server was started from another agent's session; the session's record names this one.
    servedBy(other);
    vi.mocked(sessionWorkPaths).mockClear();
    const start = (await sessionStart(root, "startup")).hookSpecificOutput!.additionalContext!;
    expect(start).toContain("Your memory (non-canonical");
    // The session's room is asked for because its record names an agent.
    // Without a launch ID, no launch's block holds the instructions, so the room keeps them.
    expect(roomSections).toHaveBeenCalledWith(hookSession, {});
    expect(start).toContain("- commitment review/888");
    // No check against the owner rules has settled it yet, so it says so (ADR-0693).
    expect(start).toContain(
      "- decision apps/layout (unchecked against owner rules: not_checked_yet): Keep one command per module under apps. [memory_",
    );
    expect(start).toContain("`lervo knowledge ack --applied-memory <memory-id>`");
    expect(sessionWorkPaths).toHaveBeenCalledTimes(1);
    // The text reached the session at its start, so the read it is scoped to does not repeat it.
    const read = await tool(root, "Read", { file_path: resolve(root, "apps/a.ts") });
    // A read runs no Git for the work's files: only session start ranks by them.
    expect(sessionWorkPaths).toHaveBeenCalledTimes(1);
    expect(read.hookSpecificOutput?.additionalContext ?? "").not.toContain("Keep one command");

    const recorded = await deliveries(root);
    expect(recorded[0]).toMatchObject({
      trigger: "session_start",
      agentId,
      loadedMemory: [
        expect.objectContaining({ form: "text", anchors: "unknown" }),
        expect.objectContaining({ form: "text", anchors: "none" }),
      ],
    });
    expect(recorded.some((delivery) => JSON.stringify(delivery).includes("Keep one command"))).toBe(
      false,
    );
    expect(
      recorded.find((delivery) => delivery.trigger === "tool_call" && "loadedMemory" in delivery),
    ).toBeUndefined();
    expect(recorded.every((delivery) => delivery.agentId === agentId)).toBe(true);
    // Below writer schema 24 no delivery carries the memory measures (ADR-0726).
    expect(recorded.some((delivery) => "memorySelection" in delivery)).toBe(false);
    expect(recorded.some((delivery) => "memoryCharacters" in delivery)).toBe(false);
  });

  it("checks an agent's memory against the rule set's digest, reading no rule body (pli_34cf6939)", async () => {
    const root = await agentRepository();
    vi.mocked(readDeliverableKnowledgeRules).mockClear();
    vi.mocked(readKnowledgeRuleSetDigest).mockClear();
    const storage = await openKnowledgeStoreStorage(root);
    try {
      const memory = await readSessionMemory({
        storage,
        evidenceRoot: root,
        executionRoot: root,
        agentId,
        deadlineMs: performance.now() + 10_000,
        now: new Date(),
      });
      expect(memory!.entries.find((stored) => stored.entry.kind === "decision")).toMatchObject({
        canonUnchecked: "not_checked_yet",
      });
    } finally {
      await storage.close();
    }
    const shown = io(root);
    expect(
      await runAgentMemoryReadCommand(["show"], shown.value, sessionEnvironment()),
      shown.stderr.join(""),
    ).toBe(0);
    expect(shown.stdout.join("")).toContain(
      "- decision apps/layout (unchecked against owner rules: not_checked_yet)",
    );
    // The hook's read and the command's each ask for the digest; neither reads the rules' text.
    expect(readKnowledgeRuleSetDigest).toHaveBeenCalledTimes(2);
    expect(readDeliverableKnowledgeRules).not.toHaveBeenCalled();
  });

  // Every read hook opened the project's store and checked all of an agent's entries against canon,
  // even when it selected none of them (pli_34cf6939).
  it("reads the state of what a call selects alone, and nothing more when it selects none", async () => {
    const root = await agentRepository();
    const storage = await openKnowledgeStoreStorage(root);
    try {
      const [template] = (await readAgentMemory(storage, agentId)).entries;
      const record = (changes: Partial<AgentMemoryEntry>) =>
        recordAgentMemory(storage, {
          entry: { ...template!.entry, kind: "decision", anchors: [], closesOn: [], ...changes },
          checkEvidence: async () => ({ verdict: "verified" }),
        });
      await record({
        subject: "docs/plan",
        scope: { paths: ["docs/"], actions: [] },
        anchors: [{ kind: "plan_item", itemId: `pli_${"1".repeat(24)}` }],
      });
      await record({
        agentId: other,
        subject: "tools/role",
        scope: { paths: ["tools/"], actions: [] },
        source: { ...template!.entry.source, origin: "rise" },
        level: "role",
        rise: {
          role: "developer",
          shape: "instruction",
          at: template!.entry.recordedAt,
          sources: ["1", "2"].map((digit) => `memory_${digit.repeat(24)}`),
        },
      });
      await record({
        agentId: other,
        subject: "scripts/team",
        scope: { paths: ["scripts/"], actions: [] },
        source: { ...template!.entry.source, origin: "rise" },
        level: "repository",
        rise: {
          role: null,
          shape: "instruction",
          at: template!.entry.recordedAt,
          sources: ["3", "4"].map((digit) => `memory_${digit.repeat(24)}`),
        },
      });
      await record({
        agentId: other,
        subject: "infra/deploy",
        scope: { paths: ["infra/"], actions: [] },
      });
      const read = async (
        paths: string | string[],
        delivered: Record<string, string> = {},
        givenBefore: Record<string, string> = {},
      ) => {
        vi.mocked(openProjectStorage).mockClear();
        vi.mocked(readAgentRoleId).mockClear();
        vi.mocked(readKnowledgeRuleSetDigest).mockClear();
        const memory = await readSessionMemory({
          storage,
          evidenceRoot: root,
          executionRoot: root,
          agentId,
          delivered,
          givenBefore,
          triggers: [paths].flat().map((path) => ({ kind: "read", paths: [path] })),
          deadlineMs: performance.now() + 10_000,
          now: new Date(),
        });
        return {
          subjects: memory?.entries.map((stored) => stored.entry.subject) ?? null,
          memory,
          opened: [openProjectStorage, readAgentRoleId, readKnowledgeRuleSetDigest].map(
            (reader) => vi.mocked(reader).mock.calls.length,
          ),
        };
      };
      expect(await read("src/a.ts")).toMatchObject({ subjects: null, opened: [0, 0, 0] });
      // No plan anchor on the entry it selects: no project store.
      expect(await read("apps/a.ts")).toMatchObject({
        subjects: ["apps/layout"],
        opened: [0, 0, 1],
      });
      const planned = await read("docs/a.md");
      expect(planned).toMatchObject({ subjects: ["docs/plan"], opened: [1, 0, 1] });
      expect(planned.memory!.entries[0]).toMatchObject({ canonUnchecked: "not_checked_yet" });
      expect(planned.memory!.states.size).toBe(1);
      // Given already, the same entry is not read again.
      const [given] = planned.memory!.entries;
      expect(await read("docs/a.md", { [given!.itemId]: given!.contentHash })).toMatchObject({
        subjects: null,
        opened: [0, 0, 0],
      });
      // Nor is a folder's lesson an earlier context was given, for a look inside it (ADR-1074).
      expect(await read("docs/a.md", {}, { [given!.itemId]: given!.contentHash })).toMatchObject({
        subjects: null,
        opened: [0, 0, 0],
      });
      // Another agent's lesson reaches this one through their role, so the role is read.
      expect(await read("tools/a.ts")).toMatchObject({
        subjects: ["tools/role"],
        opened: [0, 1, 1],
      });
      // The team's lesson reaches every agent, whoever wrote it, so no role is read for it.
      expect(await read("scripts/a.ts")).toMatchObject({
        subjects: ["scripts/team"],
        opened: [0, 0, 1],
      });
      // A later step of the same command selects too, not the first alone (pli_1035c1a5).
      expect(await read(["src/a.ts", "apps/a.ts"])).toMatchObject({ subjects: ["apps/layout"] });
      // Another agent's own entry reaches this one only once a handoff gave it to the session.
      expect(await read("infra/a.ts")).toMatchObject({ subjects: null });
      const theirs = (await readAgentMemory(storage, other)).entries.find(
        (stored) => stored.entry.subject === "infra/deploy",
      )!;
      const handoff = { [theirs.itemId]: `subject:${theirs.contentHash}` };
      expect(await read("infra/a.ts", handoff)).toMatchObject({
        subjects: ["infra/deploy"],
      });
    } finally {
      await storage.close();
    }
  });

  it("matches a call's paths with what can reach the agent alone, however much the others keep (pli_bb37af07)", async () => {
    const root = await agentRepository();
    const storage = await openKnowledgeStoreStorage(root);
    try {
      const [template] = (await readAgentMemory(storage, agentId)).entries;
      const matched = async () => {
        let reads = 0;
        const memory = await readSessionMemory({
          storage,
          evidenceRoot: root,
          executionRoot: root,
          agentId,
          delivered: {},
          triggers: [
            {
              kind: "read",
              // Read once for each scope path an entry is matched by.
              get paths() {
                reads += 1;
                return ["apps/a.ts"];
              },
            },
          ],
          deadlineMs: performance.now() + 10_000,
          now: new Date(),
        });
        return { reads, subjects: memory?.entries.map((stored) => stored.entry.subject) };
      };
      const alone = await matched();
      expect(alone.reads).toBeGreaterThan(0);
      expect(alone.subjects).toEqual(["apps/layout"]);
      for (const subject of ["apps/one", "apps/two", "apps/three"])
        await recordAgentMemory(storage, {
          entry: {
            ...template!.entry,
            agentId: other,
            subject,
            kind: "decision",
            scope: { paths: ["apps/"], actions: [] },
            anchors: [],
            closesOn: [],
          },
          checkEvidence: async () => ({ verdict: "verified" }),
        });
      expect((await readAgentMemory(storage, other)).entries).toHaveLength(3);
      expect(await matched()).toEqual(alone);
    } finally {
      await storage.close();
    }
  });

  it("records each delivery's memory characters, and selection time only from a tool hook, at schema 24 (ADR-0726)", async () => {
    const root = await agentRepository(24);
    await launchSession(hookSession);
    servedBy(null);
    // The read comes first, so its hook, not the start, gives the entry and the path rule.
    await tool(root, "Read", { file_path: resolve(root, "apps/a.ts") });
    const start = (await sessionStart(root, "startup")).hookSpecificOutput!.additionalContext!;
    await hook(root, [], {
      hook_event_name: "UserPromptSubmit",
      prompt: "How should apps/layout keep its commands?",
      cwd: root,
    });
    // A prompt that recalls an entry records its block's characters.
    const recalled = await deliverPromptMemory({
      evidenceRoot: root,
      executionRoot: root,
      provider: "claude",
      providerSessionId: "session-recall",
      agentId,
      prompt: "How should apps/layout keep its commands?",
      characterLimit: async () => 1500,
      deadlineMs: Number.POSITIVE_INFINITY,
      now: new Date(),
    });
    expect(recalled).toContain("apps/layout");

    const recorded = await deliveries(root);
    const first = recorded.find((delivery) => delivery.trigger === "session_start")!;
    const memory = start.slice(start.indexOf("Your memory (non-canonical"));
    // The block's own characters, within the start share, and never its text.
    expect(first.memoryCharacters).toBeGreaterThan(0);
    expect(first.memoryCharacters).toBeLessThanOrEqual(Math.min(1_500, memory.length));
    expect(
      recorded.find((delivery) => delivery.trigger === "prompt" && "memoryCharacters" in delivery),
    ).toMatchObject({ memoryCharacters: recalled!.length });
    // A session start and a prompt choose memory beside other work, which the process's clocks
    // count too, so only the tool hook, which chooses alone, records a selection time.
    const timed = recorded.filter((delivery) => "memorySelection" in delivery);
    expect(timed.map((delivery) => delivery.trigger)).toEqual(["tool_call"]);
    expect(timed[0]!.memorySelection).toEqual({
      wallMicroseconds: expect.any(Number),
      cpuMicroseconds: expect.any(Number),
    });
    expect(recorded.filter((delivery) => delivery.trigger === "prompt").length).toBeGreaterThan(0);
  });

  it("gives a tool hook's first recorded delivery the selection time of every call, and times no read for a prompt (ADR-0726)", async () => {
    const root = await agentRepository(24);
    /** A meter that counts its steps; a taken step is one microsecond. */
    const counting = () => {
      let steps = 0;
      let pending = 0;
      const meter: MemorySelectionMeter = {
        measure: (work) => {
          steps += 1;
          pending += 1;
          return work();
        },
        take: () => {
          if (pending === 0) return undefined;
          const time = { wallMicroseconds: pending, cpuMicroseconds: pending };
          pending = 0;
          return time;
        },
      };
      return { meter, steps: () => steps };
    };
    const deliver = (
      calls: Parameters<typeof deliverTerminalKnowledge>[0]["calls"],
      meter: MemorySelectionMeter,
      occasion: string,
    ) =>
      deliverTerminalKnowledge({
        evidenceRoot: root,
        executionRoot: root,
        provider: "claude",
        providerSessionId: "session-meter",
        calls,
        characterLimit: 6000,
        occasion,
        agentId,
        memoryMeter: meter,
        deadlineMs: Number.POSITIVE_INFINITY,
        now: new Date(),
      });

    // The first call brings the entry scoped to apps/; the second chooses nothing and records
    // nothing, yet its selection is time the hook spent: the read and both calls' choices.
    const calls = counting();
    const answer = await deliver(
      [
        { kind: "read", paths: [resolve(root, "apps/a.ts")] },
        { kind: "read", paths: [resolve(root, "notes/b.md")] },
      ],
      calls.meter,
      "toolu_meter",
    );
    expect(answer.text).toContain("Keep one command per module under apps.");
    const timed = (await deliveries(root)).filter((delivery) => "memorySelection" in delivery);
    expect(calls.steps()).toBe(3);
    expect(timed.map((delivery) => delivery.memorySelection)).toEqual([
      { wallMicroseconds: 3, cpuMicroseconds: 3 },
    ]);

    // A prompt carries no memory here, so its hook reads none.
    const prompt = counting();
    await deliver([{ kind: "prompt" }], prompt.meter, "prompt:meter");
    expect(prompt.steps()).toBe(0);
  });

  it("keeps memory that went to rest in the session until a rule change is told (delivery)", async () => {
    const root = await agentRepository();
    await launchSession(hookSession);
    servedBy(null);
    await sessionStart(root, "startup");
    await tool(root, "Read", { file_path: resolve(root, "apps/a.ts") });
    const received = await readTerminalKnowledgeSession(root, "claude", hookSession);
    const storage = await openKnowledgeStoreStorage(root);
    const rested = await (async () => {
      try {
        const [layout] = (await readAgentMemory(storage, agentId)).entries.filter(
          (stored) => stored.entry.subject === "apps/layout",
        );
        expect(received.delivered[layout!.itemId]).toBeDefined();
        const at = new Date(Date.parse(layout!.entry.recordedAt) + 1000).toISOString();
        await recordAgentMemory(storage, {
          entry: { ...layout!.entry, dormant: { reason: "retired", at }, recordedAt: at },
          checkEvidence: async () => ({ verdict: "verified" }),
        });
        return layout!.itemId;
      } finally {
        await storage.close();
      }
    })();
    // Only memory changed: the delivery-set digest covers owner rules alone, so nothing is told.
    const after = await tool(root, "Edit", { file_path: resolve(root, "apps/a.ts") });
    expect(after.hookSpecificOutput?.additionalContext ?? "").not.toContain("no longer delivered");
    const kept = await readTerminalKnowledgeSession(root, "claude", hookSession);
    expect(kept.delivered[rested]).toBe(received.delivered[rested]);
  });

  it("recalls on a served prompt as the session's own agent", async () => {
    const root = await agentRepository();
    await promisify(execFile)("git", [
      "-C",
      root,
      "remote",
      "add",
      "origin",
      "https://github.com/o/r.git",
    ]);
    await launchSession(hookSession);
    servedBy(null);
    const before = await storeSeqs(root);
    const prompt = await hook(root, [], {
      hook_event_name: "UserPromptSubmit",
      prompt: "Where is PR #888 now?",
      cwd: root,
    });
    expect(prompt.hookSpecificOutput?.additionalContext).toContain(
      "commitment review/888 (unchecked against owner rules: not_checked_yet): Ask Orin to review the schema pull request.",
    );
    // The turn's marker keeps where the store stood before the prompt's own delivery (pli_0411f564).
    const marker = await sessionOpenTerminalTurn(root, sha256(`claude\0${hookSession}`));
    const after = await storeSeqs(root);
    expect(marker?.knowledgeSeqAtPrompt).toBeGreaterThanOrEqual(before.latest);
    expect(marker?.knowledgeSeqAtPrompt).toBeLessThan(after.promptDelivery!);
  });

  it("gives an agent's session its room again after compaction, so its persona holds", async () => {
    const root = await agentRepository();
    await launchSession(hookSession);
    servedBy(other);
    await sessionStart(root, "compact");
    // The room block, which carries the agent's persona (pli_39b90759), is sent again.
    // Without a launch ID, no launch's block holds the instructions, so the room keeps them.
    expect(roomSections).toHaveBeenCalledWith(hookSession, {});
  });

  it("keeps the lessons and names what it left out when the room does not fit (ADR-0919)", async () => {
    const root = await agentRepository();
    await launchSession(hookSession);
    servedBy(other);
    const room = [
      { kind: "identity", name: "who you are", text: "Lervo room: you are Juno." },
      { kind: "team", name: "the team", text: `Team: ${"t".repeat(3_000)}` },
      { kind: "guide", name: "how to hand work over", text: `Guide: ${"g".repeat(7_000)}` },
    ] as const;
    vi.mocked(roomSections).mockResolvedValueOnce([...room]);
    const start = (await sessionStart(root, "compact")).hookSpecificOutput!.additionalContext!;
    expect(start.length).toBeLessThanOrEqual(9_000);
    expect(start).toContain("Your memory (non-canonical");
    expect(start).toContain("- commitment review/888");
    expect(start).toContain(room[1].text);
    expect(start).not.toContain("Guide: g");
    const [, path] =
      /only up to 9000 characters: how to hand work over\. Read them in (\S+) when you need them\.$/u.exec(
        start,
      )!;
    expect(await readFile(path!, "utf8")).toBe(`## how to hand work over\n\n${room[2].text}\n`);
    expect((await stat(path!)).mode & 0o777).toBe(0o600);
    // A later start that fits leaves no file that claims something is missing.
    await sessionStart(root, "resume");
    await expect(stat(path!)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("defers a rule a Codex start has no room for, and never records it as delivered (ADR-0919)", async () => {
    const root = await agentRepository();
    await launchSession(hookSession, agentId, "codex");
    servedBy(null);
    // First by ID, so the start would pack it whatever its length.
    const long = `rule_${"0".repeat(24)}`;
    await commitFile(
      root,
      `docs/instructions/generated/${long}.md`,
      `---\nlervo:\n  durableInstruction:\n    ruleId: ${long}\n    weight: required\n---\n\n# Long rule\n\n${"long ".repeat(660)}\n`,
    );
    vi.mocked(roomSections).mockResolvedValueOnce([
      { kind: "identity", name: "who you are", text: "i".repeat(220) },
      { kind: "team", name: "the team", text: "t".repeat(900) },
      { kind: "guide", name: "how to hand work over", text: "g".repeat(3_900) },
    ]);
    const say = async (input: Record<string, unknown>) => {
      const output = io(root, JSON.stringify({ session_id: hookSession, cwd: root, ...input }));
      await runTerminalHookCommand(["--provider", "codex", "--contract", "2"], output.value, {
        createTerminalStageObservation: () => new DisabledTerminalStageObservation(),
      });
      return (
        JSON.parse(output.stdout.join("")) as {
          hookSpecificOutput: { additionalContext: string };
        }
      ).hookSpecificOutput.additionalContext;
    };
    const start = await say({ hook_event_name: "SessionStart", source: "resume" });
    expect(start.length).toBeLessThanOrEqual(4_000);
    expect(start).toContain("Lervo knowledge v");
    expect(start).toContain("how to hand work over");
    expect(start).not.toContain("long long");
    const loaded = (await deliveries(root)).flatMap(
      (delivery) => (delivery.loadedRuleIds as string[] | undefined) ?? [],
    );
    expect(loaded).not.toContain(long);
    const session = await readTerminalKnowledgeSession(root, "codex", hookSession);
    expect(session.delivered[long]).toBeUndefined();
    const next = await say({
      hook_event_name: "UserPromptSubmit",
      prompt: "go on",
      turn_id: "turn-1",
    });
    expect(next).toContain("long ".repeat(660).trim());
  });

  it("gives the owner's own terminal no memory, even served by the agent's server", async () => {
    const root = await agentRepository();
    // The hooks' session has no launch record; the server's environment names the agent.
    servedBy(agentId);
    const start = (await sessionStart(root, "startup")).hookSpecificOutput?.additionalContext ?? "";
    expect(start).not.toContain("Your memory");
    // The server's agent identity no longer brings the room block either.
    expect(roomSections).not.toHaveBeenCalled();
    const read = await tool(root, "Read", { file_path: resolve(root, "apps/a.ts") });
    expect(read.hookSpecificOutput?.additionalContext ?? "").not.toContain("Keep one command");
    expect(await readAgentMemoryUnattributed(root)).toBeNull();
  });

  it("delivers no memory and raises attention when the launch records do not read", async () => {
    const root = await agentRepository();
    await launchSession(hookSession);
    await writeFile(hostedLaunchRecordsPath(sessionEnvironment()), "{ not json");
    servedBy(agentId);
    const start = (await sessionStart(root, "startup")).hookSpecificOutput?.additionalContext ?? "";
    expect(start).not.toContain("Your memory");
    const read = await tool(root, "Read", { file_path: resolve(root, "apps/a.ts") });
    expect(read.hookSpecificOutput?.additionalContext ?? "").not.toContain("Keep one command");
    const unattributed = await readAgentMemoryUnattributed(root);
    expect(unattributed).toMatchObject({
      reason: "launch_records_unreadable",
      captures: 0,
      deliveries: 2,
    });
    expect(agentMemoryUnattributedAttentionItems(unattributed, new Date())).toEqual([
      expect.objectContaining({ kind: "agent_memory_unattributed", deliveries: 2 }),
    ]);
  });

  it("recalls on a prompt that names an anchor, and not on one that only shares a word", async () => {
    const root = await agentRepository();
    // A prompt's pull requests are the origin remote's.
    await promisify(execFile)("git", [
      "-C",
      root,
      "remote",
      "add",
      "origin",
      "https://github.com/o/r.git",
    ]);
    const recall = (prompt: string) =>
      deliverPromptMemory({
        evidenceRoot: root,
        executionRoot: root,
        provider: "claude",
        providerSessionId: "session-recall",
        agentId,
        prompt,
        characterLimit: async () => 1500,
        deadlineMs: Number.POSITIVE_INFINITY,
        now: new Date(),
      });
    expect(await recall("Did anyone review the schema?")).toBeNull();
    expect(await recall("Where is PR #888 now?")).toContain(
      "commitment review/888 (unchecked against owner rules: not_checked_yet): Ask Orin to review the schema pull request.",
    );
    expect(await recall("And PR #888 again?")).toBeNull();
    expect(
      await deliverPromptMemory({
        ...{ evidenceRoot: root, executionRoot: root },
        provider: "claude",
        providerSessionId: "s",
        agentId: null,
        prompt: "pr 888",
        characterLimit: async () => 1500,
        deadlineMs: Number.POSITIVE_INFINITY,
        now: new Date(),
      }),
    ).toBeNull();
    const recorded = await deliveries(root);
    expect(recorded.at(-1)).toMatchObject({ trigger: "prompt", selectedRuleIds: [] });
  });

  it("records a prompt's recall as carrying no rule, so what reached the session stays known (ADR-1021)", async () => {
    const root = await agentRepository(34);
    await promisify(execFile)("git", [
      "-C",
      root,
      "remote",
      "add",
      "origin",
      "https://github.com/o/r.git",
    ]);
    await sessionStart(root, "startup");
    await remember(root, [
      "--kind",
      "decision",
      "--subject",
      "review/888",
      "--text",
      "The schema pull request keeps old readers.",
      "--anchor",
      "pr:o/r#888",
    ]);
    const recalled = await deliverPromptMemory({
      evidenceRoot: root,
      executionRoot: root,
      provider: "claude",
      providerSessionId: hookSession,
      agentId,
      prompt: "Where is PR #888 now?",
      characterLimit: async () => 1500,
      deadlineMs: Number.POSITIVE_INFINITY,
      now: new Date(),
    });
    expect(recalled).not.toBeNull();
    expect((await deliveries(root)).at(-1)).toMatchObject({
      trigger: "prompt",
      ruleForms: [],
      subagentDigest: null,
    });
  });

  it("keeps the store's last sequence at the prompt, before its recall, so the turn's deliveries come after it (pli_0411f564)", async () => {
    const root = await agentRepository();
    await promisify(execFile)("git", [
      "-C",
      root,
      "remote",
      "add",
      "origin",
      "https://github.com/o/r.git",
    ]);
    const latest = async () => {
      const store = await openKnowledgeStoreStorage(root);
      try {
        return store.events.latestSeq!() ?? 0;
      } finally {
        await store.close();
      }
    };
    const recall = (prompt: string, opened: (seq: number) => void) =>
      deliverPromptMemory({
        evidenceRoot: root,
        executionRoot: root,
        provider: "claude",
        providerSessionId: "session-window",
        agentId,
        prompt,
        characterLimit: async () => 1500,
        opened,
        deadlineMs: Number.POSITIVE_INFINITY,
        now: new Date(),
      });
    const quiet = vi.fn();
    const before = await latest();
    expect(await recall("Did anyone review the schema?", quiet)).toBeNull();
    expect(quiet.mock.calls).toEqual([[before]]);
    const kept = vi.fn();
    const atPrompt = await latest();
    expect(await recall("Where is PR #888 now?", kept)).toContain("commitment review/888");
    expect(kept.mock.calls).toEqual([[atPrompt]]);
    // The prompt's own delivery is the first after the kept sequence.
    expect(await latest()).toBe(atPrompt + 1);
    const nobody = vi.fn();
    await deliverPromptMemory({
      ...{ evidenceRoot: root, executionRoot: root },
      provider: "claude",
      providerSessionId: "s",
      agentId: null,
      prompt: "pr 888",
      characterLimit: async () => 1500,
      opened: nobody,
      deadlineMs: Number.POSITIVE_INFINITY,
      now: new Date(),
    });
    expect(nobody).not.toHaveBeenCalled();
  });

  it("hands over another agent's subject lines when the prompt names what they hold", async () => {
    const root = await agentRepository();
    await promisify(execFile)("git", [
      "-C",
      root,
      "remote",
      "add",
      "origin",
      "https://github.com/o/r.git",
    ]);
    const haru = `agt_${"e".repeat(24)}`;
    const text = await deliverPromptMemory({
      evidenceRoot: root,
      executionRoot: root,
      provider: "claude",
      providerSessionId: "session-haru",
      agentId: haru,
      prompt: "Take over PR #888 from Noel.",
      characterLimit: async () => 1500,
      deadlineMs: Number.POSITIVE_INFINITY,
      now: new Date(),
    });
    expect(text).toContain(`- commitment review/888 (agent ${agentId}, agent_record in ${here})`);
    expect(text).not.toContain("Ask Orin to review");
    const usage = io(root);
    expect(await runAgentMemoryReadCommand(["usage", "--json"], usage.value, {})).toBe(0);
    expect(JSON.parse(usage.stdout.join("")).byAgent[agentId]).toMatchObject({ shown: 1 });
  });

  it("shows and recalls the asking agent's entries, marked non-canonical", async () => {
    const root = await agentRepository();
    const read = async (args: string[]) => {
      const output = io(root);
      expect(
        await runAgentMemoryReadCommand(args, output.value, sessionEnvironment()),
        output.stderr.join(""),
      ).toBe(0);
      return output.stdout.join("");
    };
    expect(await read(["show"])).toContain("- decision apps/layout");
    expect(await read(["show", "apps/layout", "--agent", agentId])).toContain(
      "Keep one command per module under apps.",
    );
    const recalled = await read(["recall", "orin", "review"]);
    expect(recalled).toContain("Non-canonical");
    expect(recalled).toContain(`agent_record in ${here}`);
    expect((await deliveries(root)).at(-1)).toMatchObject({ trigger: "recall", adapter: "cli" });
  });

  it("records the text show gives as read, and not the list of subjects", async () => {
    const root = await agentRepository();
    const show = async (args: string[]) => {
      const output = io(root);
      expect(
        await runAgentMemoryReadCommand(["show", ...args], output.value, sessionEnvironment()),
        output.stderr.join(""),
      ).toBe(0);
    };
    const before = (await deliveries(root)).length;
    await show([]);
    await show(["--json"]);
    expect(await deliveries(root)).toHaveLength(before);
    for (const args of [["apps/layout"], ["apps/layout", "--json"]]) {
      await show(args);
      expect((await deliveries(root)).at(-1)).toMatchObject({
        trigger: "recall",
        adapter: "cli",
        loadedMemory: [expect.objectContaining({ form: "text" })],
        omittedMemory: [],
      });
    }
  });

  it.each([
    [
      "held against an owner rule",
      "against_canon",
      {
        heldAgainstCanon: {
          ruleIds: [`rule_${"7".repeat(24)}`],
          ruleSetDigest: `sha256:${"7".repeat(64)}`,
          checkedAt: "2026-12-28T00:00:00.000Z",
        },
      },
    ],
    [
      "dormant",
      "not_applicable",
      { dormant: { reason: "unused", sessions: 10, at: "2026-12-28T00:00:00.000Z" } },
    ],
  ] as const)("counts no text of an entry that is %s as read by show", async (_, reason, mark) => {
    const root = await agentRepository();
    const storage = await openKnowledgeStoreStorage(root);
    try {
      const current = (await readAgentMemory(storage, agentId)).entries.find(
        (stored) => stored.entry.subject === "apps/layout",
      )!;
      await recordAgentMemory(storage, {
        entry: {
          ...current.entry,
          ...mark,
          recordedAt: new Date().toISOString(),
        } as AgentMemoryEntry,
        checkEvidence: async () => ({ verdict: "verified" }),
      });
    } finally {
      await storage.close();
    }
    for (const args of [["apps/layout"], ["apps/layout", "--json"]]) {
      const output = io(root);
      expect(
        await runAgentMemoryReadCommand(["show", ...args], output.value, sessionEnvironment()),
        output.stderr.join(""),
      ).toBe(0);
      expect((await deliveries(root)).at(-1)).toMatchObject({
        trigger: "recall",
        loadedMemory: [],
        omittedMemory: [expect.objectContaining({ reason })],
      });
    }
  });

  it("gives the whole answer and says so when the read cannot be recorded", async () => {
    const root = await agentRepository();
    const before = (await deliveries(root)).length;
    const read = async (args: string[]) => {
      const output = io(root);
      expect(await runAgentMemoryReadCommand(args, output.value, sessionEnvironment())).toBe(0);
      expect(output.stderr.join("")).toMatch(/^agent_memory_read_unrecorded: .*ERR_SQLITE_ERROR/u);
      return output.stdout.join("");
    };
    // Another process holds the store's write lock past the wait for it.
    const lock = new DatabaseSync(resolve(await knowledgeStoreDirectoryOf(root), "events.sqlite"));
    try {
      lock.exec("BEGIN IMMEDIATE");
      expect(JSON.parse(await read(["show", "apps/layout", "--json"])).entries).toHaveLength(1);
    } finally {
      lock.close();
    }
    // The same failure without the wait.
    for (const args of [
      ["show", "apps/layout"],
      ["recall", "command", "module"],
    ]) {
      vi.mocked(recordKnowledgeDelivery).mockImplementationOnce(() => {
        throw Object.assign(new Error("database is locked"), { code: "ERR_SQLITE_ERROR" });
      });
      expect(await read(args)).toContain("Keep one command per module under apps.");
    }
    expect(await deliveries(root)).toHaveLength(before);
  }, 30_000);

  it("says what a recall could not search, beside a whole answer", async () => {
    const root = await agentRepository();
    vi.mocked(recallAgentMemory).mockResolvedValueOnce({
      results: [],
      unreadable: 1,
      unowned: 3,
      unsearched: 2,
    });
    const output = io(root);
    expect(
      await runAgentMemoryReadCommand(
        ["recall", "module", "--json"],
        output.value,
        sessionEnvironment(),
      ),
    ).toBe(0);
    expect(JSON.parse(output.stdout.join("")).results).toEqual([]);
    expect(output.stderr.join("")).toMatch(
      /^agent_memory_recall_incomplete: .* 1 of this agent's could not be read, 3 more .* may be another agent's, and 2 others are past/u,
    );
  });

  it("withholds every version of an item canon holds back, in text and in JSON", async () => {
    const root = await agentRepository();
    const storage = await openKnowledgeStoreStorage(root);
    try {
      const [current] = (await readAgentMemory(storage, agentId)).entries.filter(
        (stored) => stored.entry.subject === "apps/layout",
      );
      // The hold is a new version with the same text; the version before it has none.
      await recordAgentMemory(storage, {
        entry: {
          ...current!.entry,
          heldAgainstCanon: {
            ruleIds: [`rule_${"7".repeat(24)}`],
            ruleSetDigest: `sha256:${"7".repeat(64)}`,
            checkedAt: new Date().toISOString(),
          },
          recordedAt: new Date().toISOString(),
        },
        checkEvidence: async () => ({ verdict: "verified" }),
      });
      // Then the agent records new text: the held version, and the one before it, stay withheld.
      await recordAgentMemory(storage, {
        entry: {
          ...current!.entry,
          text: "Keep commands grouped by area under apps.",
          recordedAt: new Date(Date.now() + 1000).toISOString(),
        },
        checkEvidence: async () => ({ verdict: "verified" }),
      });
    } finally {
      await storage.close();
    }
    const read = async (args: string[]) => {
      const output = io(root);
      expect(
        await runAgentMemoryReadCommand(args, output.value, sessionEnvironment()),
        output.stderr.join(""),
      ).toBe(0);
      return output.stdout.join("");
    };
    const recalled = await read(["recall", "apps", "layout", "module"]);
    expect(recalled).toContain("its text is withheld");
    expect(recalled).not.toContain("Keep one command per module");
    expect(await read(["recall", "apps", "layout", "module", "--json"])).not.toContain(
      "Keep one command per module",
    );
    // The held version and the one before it, both with the held text, are withheld.
    expect(recalled.split("its text is withheld")).toHaveLength(3);
    expect((await deliveries(root)).at(-1)).toMatchObject({
      trigger: "recall",
      omittedMemory: expect.arrayContaining([expect.objectContaining({ reason: "against_canon" })]),
    });
  });

  it("gives a text again once its current version is unheld, after a release or a new record", async () => {
    const held = "Keep one command per module under apps.";
    for (const between of [[], ["Keep commands grouped by area under apps."]]) {
      const root = await agentRepository();
      const storage = await openKnowledgeStoreStorage(root);
      try {
        const [current] = (await readAgentMemory(storage, agentId)).entries.filter(
          (stored) => stored.entry.subject === "apps/layout",
        );
        let at = Date.now();
        // The check against canon sets and releases a hold, writing against the version it read.
        const latest = async () =>
          (await readAgentMemory(storage, agentId)).entries.find(
            (stored) => stored.itemId === current!.itemId,
          )!.contentHash;
        const write = async (text: string, hold: boolean, byCheck: boolean) =>
          recordAgentMemory(storage, {
            entry: {
              ...current!.entry,
              text,
              ...(hold
                ? {
                    heldAgainstCanon: {
                      ruleIds: [`rule_${"7".repeat(24)}`],
                      ruleSetDigest: `sha256:${"7".repeat(64)}`,
                      checkedAt: new Date(at).toISOString(),
                    },
                  }
                : {}),
              recordedAt: new Date((at += 1000)).toISOString(),
            },
            checkEvidence: async () => ({ verdict: "verified" }),
            ...(byCheck ? { expectedContentHash: await latest() } : {}),
          });
        // v2 holds the text. Either a rule change releases it as v3 with the same text, or the
        // agent records other text and then the held text again, which is found consistent.
        await write(held, true, true);
        for (const text of between) await write(text, false, false);
        await write(held, false, between.length === 0);
      } finally {
        await storage.close();
      }
      const output = io(root);
      expect(
        await runAgentMemoryReadCommand(
          ["recall", "apps", "layout", "module"],
          output.value,
          sessionEnvironment(),
        ),
        output.stderr.join(""),
      ).toBe(0);
      const recalled = output.stdout.join("");
      expect(recalled).toContain(held);
      expect(recalled).not.toContain("its text is withheld");
      const [delivery] = (await deliveries(root)).slice(-1);
      expect(delivery).toMatchObject({ trigger: "recall", omittedMemory: [] });
      expect(delivery?.loadedMemory).toEqual(
        expect.arrayContaining([expect.objectContaining({ form: "text" })]),
      );
    }
  });

  it("records a recall under the session the caller's launch record names", async () => {
    const root = await agentRepository();
    // A Codex session started inside a Claude session names both.
    await launchSession("thread-recall", agentId, "codex");
    const output = io(root);
    const environment = {
      ...sessionEnvironment(),
      CLAUDE_CODE_SESSION_ID: "outer-claude",
      CODEX_THREAD_ID: "thread-recall",
    };
    expect(
      await runAgentMemoryReadCommand(["recall", "orin"], output.value, environment),
      output.stderr.join(""),
    ).toBe(0);
    expect((await deliveries(root)).at(-1)).toMatchObject({
      trigger: "recall",
      sessionDigest: sha256("thread-recall"),
    });
  });

  it("shows and recalls nothing for anyone but the session's own agent", async () => {
    const root = await agentRepository();
    const refused = async (environment: NodeJS.ProcessEnv, args: string[]) => {
      const output = io(root);
      expect(await runAgentMemoryReadCommand(args, output.value, environment)).toBe(1);
      expect(output.stdout.join("")).toBe("");
      return output.stderr.join("");
    };
    for (const args of [["show"], ["recall", "orin"]]) {
      // The owner's terminal, even naming the agent.
      expect(await refused({}, [...args, "--agent", agentId])).toContain("agent_not_caller");
      // An agent asking for another agent's memory.
      expect(await refused(sessionEnvironment(), [...args, "--agent", other])).toContain(
        "agent_not_caller",
      );
      // An environment naming the agent from a session Lervo did not launch for it.
      expect(
        await refused({ ...sessionEnvironment(), CLAUDE_CODE_SESSION_ID: "session-other" }, args),
      ).toContain("agent_not_caller");
    }
    await writeFile(hostedLaunchRecordsPath(sessionEnvironment()), "{ not json");
    expect(await refused(sessionEnvironment(), ["show"])).toContain("launch_records_unreadable");
    expect(await refused(sessionEnvironment(), ["recall", "orin"])).toContain(
      "launch_records_unreadable",
    );
  });
});

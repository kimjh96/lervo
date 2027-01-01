import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

import {
  applyInitPlan,
  createInitPlan,
  readEffectNotices,
  recordEffectNotice,
} from "@lervo/project";
import { openKnowledgeStoreStorage } from "@lervo/project-storage";
import { sha256 } from "@lervo/repository-knowledge";
import {
  findSupersededMemory,
  listQueuedInstructionCaptures,
  readAgentMemory,
  readKnowledgeStore,
  recordAgentMemory,
  recordOwnerTurn,
} from "@lervo/repository-knowledge-runtime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { runAgentCommand } from "../src/agent-command.js";
import { runAgentMemoryCommand } from "../src/agent-memory-command.js";
import { runAgentMemoryPromoteCommand } from "../src/agent-memory-promote-command.js";
import { runEventContractCommand } from "../src/event-contract-command.js";
import { hostedLaunchRecordsPath, recordHostedLaunch } from "../src/hosted-launch-records.js";
import type { CliIo } from "../src/types.js";
import { NOTHING_SEEN, readSeenMemory } from "../src/agent-memory-seen.js";
import {
  EMPTY_TERMINAL_KNOWLEDGE_SESSION,
  knowledgeSubagentKey,
  writeTerminalKnowledgeSession,
} from "../src/terminal-knowledge-session.js";
import { keepLearned } from "../src/work-learned.js";

// The check of an entry --supersedes names, wrapped so a test can write between it and the rest.
vi.mock("@lervo/repository-knowledge-runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@lervo/repository-knowledge-runtime")>();
  return { ...actual, findSupersededMemory: vi.fn(actual.findSupersededMemory) };
});

vi.mock("@lervo/project", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@lervo/project")>();
  return { ...actual, recordEffectNotice: vi.fn(actual.recordEffectNotice) };
});

const execute = promisify(execFile);
const roots: string[] = [];
const configured = process.env.LERVO_USER_STATE_DIRECTORY;
/**
 * A test run inside an agent's session inherits its identity, and the fixture's `hire` would run
 * as that agent instead of as the owner; each test starts with no ambient agent or conversation.
 */
const ambient = ["LERVO_AGENT_ID", "LERVO_CONVERSATION_ID"].map(
  (name) => [name, process.env[name]] as const,
);
let stateDirectory = "";
beforeEach(async () => {
  for (const [name] of ambient) delete process.env[name];
  stateDirectory = await mkdtemp(resolve(tmpdir(), "lervo-agent-memory-state-"));
  roots.push(stateDirectory);
  process.env.LERVO_USER_STATE_DIRECTORY = stateDirectory;
});
afterEach(async () => {
  for (const [name, value] of ambient)
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  if (configured === undefined) delete process.env.LERVO_USER_STATE_DIRECTORY;
  else process.env.LERVO_USER_STATE_DIRECTORY = configured;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** The agent each repository hires; only a registered agent records its memory. */
let agentId = "";
let environment: Record<string, string> = {};

const sessionOf = (agent: string) => `0f8a2c1e-9b7d-4e3f-8a6b-${agent.slice(-12)}`;

/** Records the hosted launch of `agent`'s Claude session, which names the agent it runs as. */
async function launchSession(
  agent: string,
  session: { provider: "claude" | "codex"; id: string; conversation: string } = {
    provider: "claude",
    id: sessionOf(agent),
    conversation: `wsp_${"d".repeat(24)}`,
  },
): Promise<void> {
  await recordHostedLaunch(
    hostedLaunchRecordsPath({ LERVO_USER_STATE_DIRECTORY: stateDirectory }),
    {
      schemaVersion: 1,
      workspaceId: session.conversation,
      sessionId: session.id,
      provider: session.provider,
      projectId: "prj_agentmemory01",
      branch: "lervo/agent-memory",
      conversationMode: "native",
      argumentDigest: `sha256:${"0".repeat(64)}`,
      settingsDigest: null,
      mcpConfigDigest: null,
      preparedAt: new Date().toISOString(),
      agentId: agent,
    },
  );
}

/** The environment of `agent`'s hosted Claude session. */
const sessionEnvironment = (agent: string): Record<string, string> => ({
  LERVO_AGENT_ID: agent,
  LERVO_CONVERSATION_ID: `wsp_${"d".repeat(24)}`,
  LERVO_USER_STATE_DIRECTORY: stateDirectory,
  CLAUDE_CODE_SESSION_ID: sessionOf(agent),
});

function io(root: string, stdin = "") {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const value: CliIo = {
    cwd: root,
    stdin: async () => stdin,
    stdout: (message) => stdout.push(message),
    stderr: (message) => stderr.push(message),
  };
  return { value, stdout, stderr };
}

/** A committed repository whose writer is activated at `schema`; returns it and its commit. */
async function repository(schema: 20 | 21 = 21) {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-agent-memory-command-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_agentmemory01" }));
  const git = (...args: string[]) =>
    execute("git", ["-C", root, "-c", "user.name=T", "-c", "user.email=t@lervo.invalid", ...args]);
  await git("init", "-q", "-b", "main");
  await git("add", ".");
  await git("commit", "-q", "-m", "fixture");
  const evidence = io(root);
  expect(await runEventContractCommand(["evidence", "--json"], evidence.value)).toBe(0);
  const activate = async (apply: string[]) => {
    const step = io(root, evidence.stdout.join(""));
    const args = ["activate", "--stdin", "--schema-version", String(schema), ...apply, "--json"];
    expect(await runEventContractCommand(args, step.value), step.stderr.join("")).toBe(0);
    return JSON.parse(step.stdout.join("")) as { planId: string };
  };
  await activate(["--apply", (await activate([])).planId]);
  const hired = io(root);
  expect(
    await runAgentCommand(["hire", "--role", "developer", "--write", "--json"], hired.value),
    hired.stderr.join(""),
  ).toBe(0);
  agentId = (JSON.parse(hired.stdout.join("")) as { agentId: string }).agentId;
  await launchSession(agentId);
  environment = sessionEnvironment(agentId);
  return { root, commit: (await git("rev-parse", "HEAD")).stdout.trim() };
}

async function stored(root: string) {
  const storage = await openKnowledgeStoreStorage(root, { home: stateDirectory });
  try {
    return {
      version: readKnowledgeStore(storage).version,
      memory: (await readAgentMemory(storage, agentId)).entries,
    };
  } finally {
    await storage.close();
  }
}

describe("lervo agent memory record (ADR-0693)", () => {
  it("records a result on verified evidence and merges a later entry on its subject", async () => {
    const { root, commit } = await repository();
    const result = io(root);
    expect(
      await runAgentMemoryCommand(
        [
          "record",
          "--kind",
          "result",
          "--subject",
          "knowledge-store/schema-21",
          "--text",
          "Schema 21 reads any item kind of the pattern.",
          "--evidence",
          `commit:${commit.slice(0, 12)}`,
          "--anchor",
          "file:.lervo/project.yaml",
          "--path",
          "packages/schemas/src/",
          "--json",
        ],
        result.value,
        environment,
      ),
      result.stderr.join(""),
    ).toBe(0);
    const first = JSON.parse(result.stdout.join("")) as { itemId: string; version: number };
    expect(first).toMatchObject({ outcome: "recorded", version: 1, kind: "result" });

    const decision = io(root, "Readers fold an unknown kind as an opaque item.\n");
    expect(
      await runAgentMemoryCommand(
        ["record", "--kind", "decision", "--subject", "knowledge-store/schema-21", "--stdin"],
        decision.value,
        environment,
      ),
      decision.stderr.join(""),
    ).toBe(0);
    expect(decision.stdout.join("")).toContain(`as ${first.itemId} (store version 2)`);

    const after = await stored(root);
    expect(after.memory).toHaveLength(1);
    expect(after.memory[0]).toMatchObject({
      itemId: first.itemId,
      version: 2,
      entry: {
        kind: "decision",
        workspaceId: environment.LERVO_CONVERSATION_ID,
        text: "Readers fold an unknown kind as an opaque item.",
        source: { origin: "agent_record" },
        // The agent named the subject, so no checkout's backfill reads it as Lervo's (#1381).
        subjectFrom: "agent",
      },
    });
  });

  it("keeps --path in the form delivery matches, and refuses one no delivery is at (pli_027a1516)", async () => {
    const { root } = await repository();
    const record = async (path: string) => {
      const output = io(root);
      const args = ["record", "--kind", "decision", "--subject", "x", "--text", "y"];
      const code = await runAgentMemoryCommand(
        [...args, "--path", path],
        output.value,
        environment,
      );
      return { code, stderr: output.stderr.join("") };
    };
    for (const path of [".", ".."]) {
      const refused = await record(path);
      expect(refused.code).not.toBe(0);
      expect(refused.stderr).toContain(`--path ${path} is`);
    }
    expect((await stored(root)).version).toBe(0);
    expect(await record("./packages//new/")).toMatchObject({ code: 0 });
    expect((await stored(root)).memory[0]).toMatchObject({
      entry: { scope: { paths: ["packages/new/"] } },
    });
  });

  it("refuses a result whose evidence is missing, and writes nothing", async () => {
    const { root } = await repository();
    const refused = io(root);
    const args = ["record", "--kind", "result", "--subject", "x", "--text", "Merged it."];
    expect(
      await runAgentMemoryCommand(
        [...args, "--evidence", "commit:abcdef1234"],
        refused.value,
        environment,
      ),
    ).toBe(1);
    expect(refused.stderr.join("")).toContain("agent_memory_evidence_missing");
    const none = io(root);
    expect(await runAgentMemoryCommand(args, none.value, environment)).toBe(1);
    expect(none.stderr.join("")).toContain("agent_memory_invalid");
    expect((await stored(root)).version).toBe(0);
  });

  it("records only as the session's launched agent, registered, and never from the owner's terminal", async () => {
    const { root } = await repository();
    const args = ["record", "--kind", "decision", "--subject", "x", "--text", "y"];
    const refused = async (environment: Record<string, string>, extra: string[] = []) => {
      const output = io(root);
      expect(await runAgentMemoryCommand([...args, ...extra], output.value, environment)).toBe(1);
      return output.stderr.join("");
    };
    const other = `agt_${"e".repeat(24)}`;
    // The owner's terminal names no agent and has no launch record, so it records none.
    expect(await refused({}, ["--agent", agentId])).toContain("agent_not_caller");
    // Naming the agent without a session Lervo launched for it is not enough.
    expect(await refused({ ...environment, CLAUDE_CODE_SESSION_ID: sessionOf(other) })).toContain(
      "agent_not_caller",
    );
    // The session's launch record, not LERVO_AGENT_ID, says which agent it runs as.
    expect(await refused({ ...environment, LERVO_AGENT_ID: other })).toContain("agent_not_caller");
    // An agent never writes another agent's memory.
    expect(await refused(environment, ["--agent", other])).toContain("agent_not_caller");
    // A launched identity no agent of the project holds records nothing.
    await launchSession(other);
    expect(await refused(sessionEnvironment(other))).toContain("agent_not_registered");
    expect((await stored(root)).version).toBe(0);
    for (const [name, value] of Object.entries(environment)) vi.stubEnv(name, value);
    const routed = io(root);
    expect(
      await runAgentCommand(
        [
          "memory",
          "record",
          "--kind",
          "decision",
          "--subject",
          "x",
          "--text",
          "y",
          "--agent",
          agentId,
        ],
        routed.value,
      ),
      routed.stderr.join(""),
    ).toBe(0);
    vi.unstubAllEnvs();
  });

  it("records what a commitment waits on, and refuses a wait it cannot read", async () => {
    const { root } = await repository();
    const orin = `agt_${"e".repeat(24)}`;
    const recorded = io(root);
    expect(
      await runAgentMemoryCommand(
        [
          "record",
          "--kind",
          "commitment",
          "--subject",
          "review/888",
          "--text",
          "Merge after Orin approves.",
          "--closes-on",
          "tag:v0.78.0",
          "--waits-on",
          `room_answered:${orin}`,
        ],
        recorded.value,
        environment,
      ),
      recorded.stderr.join(""),
    ).toBe(0);
    expect((await stored(root)).memory[0]?.entry.waitsOn).toMatchObject({
      event: "room_answered",
      fromAgentId: orin,
      conversationId: environment.LERVO_CONVERSATION_ID,
    });
    const refused = io(root);
    expect(
      await runAgentMemoryCommand(
        ["record", "--kind", "commitment", "--subject", "x", "--text", "y", "--waits-on", "lunch"],
        refused.value,
        environment,
      ),
    ).toBe(1);
    expect(refused.stderr.join("")).toContain("agent_memory_invalid");
  });

  it("promotes only the owner's routed correction, from the message the owner sent in the app", async () => {
    const { root } = await repository();
    // What the owner sent in the app; the entry holds a check's wording of it.
    const said = "Ask me before you merge anything.";
    await recordOwnerTurn(root, {
      turn: said,
      precedingAgentTurn: "I merged #900.",
      messageId: `msg_${"f".repeat(24)}`,
      now: new Date(),
    });
    const record = async (
      origin: "owner_feedback" | "agent_record" | "rise",
      subject: string,
      workDigest: string | null = null,
    ) => {
      const storage = await openKnowledgeStoreStorage(root, { home: stateDirectory });
      try {
        return (
          await recordAgentMemory(storage, {
            entry: {
              schemaVersion: 1,
              agentId,
              workspaceId: null,
              subject,
              kind: "feedback",
              text: "Ask before merging.",
              scope: { paths: [], actions: [] },
              source: { origin, sessionDigest: null, workDigest, evidence: [] },
              anchors: [],
              closesOn: [],
              ...(origin === "rise"
                ? {
                    level: "repository" as const,
                    rise: {
                      role: null,
                      sources: [`memory_${"1".repeat(24)}`, `memory_${"2".repeat(24)}`],
                      shape: "instruction" as const,
                      at: "2026-11-01T10:00:00.000Z",
                    },
                  }
                : { level: "agent" as const }),
              recordedAt: "2026-12-01T10:00:00.000Z",
            },
            checkEvidence: async () => ({ verdict: "verified" }),
          })
        ).itemId;
      } finally {
        await storage.close();
      }
    };
    const routed = await record("owner_feedback", "merge/ask-first", sha256(said));
    // From a message no longer kept, or one the app never numbered.
    const unkept = await record("owner_feedback", "merge/unkept", sha256("Older words."));
    const unnumbered = await record("owner_feedback", "merge/unnumbered");
    const agents = await record("agent_record", "merge/own-words");
    const lesson = await record("rise", "merge/team-lesson");
    const owner = {};
    const refused = async (itemId: string, code: string) => {
      const run = io(root);
      expect(
        await runAgentMemoryPromoteCommand(["promote", itemId, "--json"], run.value, owner),
      ).toBe(1);
      expect(JSON.parse(run.stdout.join(""))).toMatchObject({ error: { code } });
    };
    // An agent's own words, and the team's lesson even once Lervo offered it, are not the owner's.
    await refused(agents, "memory_not_owner_feedback");
    const contentHash = (await stored(root)).memory.find(
      (item) => item.itemId === lesson,
    )!.contentHash;
    await mkdir(resolve(root, ".lervo/state/knowledge/agent-memory"), { recursive: true });
    await writeFile(
      resolve(root, ".lervo/state/knowledge/agent-memory/offers.json"),
      JSON.stringify({ schemaVersion: 1, offered: { [lesson]: contentHash } }),
    );
    await refused(lesson, "memory_not_owner_words");
    await refused(unkept, "memory_not_owner_words");
    await refused(unnumbered, "memory_not_owner_words");
    // A refusal leaves no notice and queues nothing.
    expect(await readEffectNotices(root)).toEqual([]);
    expect(await listQueuedInstructionCaptures(root)).toEqual([]);
    // An agent session never promotes.
    const fromAgent = io(root);
    expect(
      await runAgentMemoryPromoteCommand(
        ["promote", routed, "--json"],
        fromAgent.value,
        environment,
      ),
    ).toBe(1);
    expect(JSON.parse(fromAgent.stdout.join(""))).toMatchObject({ error: { code: "owner_only" } });
    // A notice that cannot be written stops the promote before anything is queued.
    vi.mocked(recordEffectNotice).mockRejectedValueOnce(new Error("journal unwritable"));
    const unnoticed = io(root);
    expect(await runAgentMemoryPromoteCommand(["promote", routed], unnoticed.value, owner)).toBe(1);
    expect(await listQueuedInstructionCaptures(root)).toEqual([]);
    const promoted = io(root);
    expect(await runAgentMemoryPromoteCommand(["promote", routed], promoted.value, owner)).toBe(0);
    expect((await readEffectNotices(root)).at(-1)).toMatchObject({
      effect: "agent_memory_promoted",
      targets: [routed],
    });
    expect(promoted.stdout.join("")).toContain("as a rule for every agent");
    // The owner's message is assessed, with the reply it answered, never the entry's wording.
    expect(await listQueuedInstructionCaptures(root)).toEqual([
      expect.objectContaining({
        ownerTurn: said,
        precedingAgentTurn: "I merged #900.",
        conversation: null,
        retained: true,
        ownerVerified: true,
        messageIds: [`msg_${"f".repeat(24)}`],
      }),
    ]);
    const missing = io(root);
    expect(
      await runAgentMemoryPromoteCommand(
        ["promote", `memory_${"0".repeat(24)}`],
        missing.value,
        owner,
      ),
    ).toBe(1);
    // Retiring is the owner's act too.
    const agentRetires = io(root);
    expect(
      await runAgentMemoryPromoteCommand(["retire", agents], agentRetires.value, environment),
    ).toBe(1);
    const retired = io(root);
    expect(await runAgentMemoryPromoteCommand(["retire", agents], retired.value, owner)).toBe(0);
    expect(
      (await stored(root)).memory.find((item) => item.itemId === agents)?.entry.dormant,
    ).toMatchObject({ reason: "retired" });
  });

  it("records from a Codex session started inside a Claude session, as its launch record says", async () => {
    const { root } = await repository();
    // A session host restarted inside a Claude session passes that session's variable on.
    const conversation = `wsp_${"e".repeat(24)}`;
    await launchSession(agentId, { provider: "codex", id: "thread-codex", conversation });
    const codex = io(root);
    expect(
      await runAgentMemoryCommand(
        ["record", "--kind", "decision", "--subject", "codex/x", "--text", "y"],
        codex.value,
        { ...environment, CLAUDE_CODE_SESSION_ID: "outer-claude", CODEX_THREAD_ID: "thread-codex" },
      ),
      codex.stderr.join(""),
    ).toBe(0);
    // The session and conversation come from the launch record, not the environment.
    expect((await stored(root)).memory[0]?.entry).toMatchObject({
      workspaceId: conversation,
      source: { sessionDigest: sha256("thread-codex") },
    });
  });

  it("refuses with launch_records_unreadable when the launch records cannot be read", async () => {
    const { root } = await repository();
    const path = hostedLaunchRecordsPath({ LERVO_USER_STATE_DIRECTORY: stateDirectory });
    for (const bytes of ["{ not json", `{"records":${JSON.stringify("x".repeat(1024 * 1024))}}`]) {
      await writeFile(path, bytes);
      const refused = io(root);
      expect(
        await runAgentMemoryCommand(
          ["record", "--kind", "decision", "--subject", "x", "--text", "y", "--json"],
          refused.value,
          environment,
        ),
      ).toBe(1);
      expect(JSON.parse(refused.stderr.join(""))).toMatchObject({
        code: "launch_records_unreadable",
      });
    }
    expect((await stored(root)).version).toBe(0);
  });

  it("writes no memory while the repository's writer is at 20", async () => {
    const { root } = await repository(20);
    const held = io(root);
    expect(
      await runAgentMemoryCommand(
        ["record", "--kind", "decision", "--subject", "x", "--text", "y"],
        held.value,
        environment,
      ),
    ).toBe(1);
    expect(held.stderr.join("")).toContain("schema 21");
    expect((await stored(root)).version).toBe(0);
  });
});

describe("two sessions of one agent recording one subject (ADR-0726 decision 5)", () => {
  it("keeps the text a session did not see beside its own, shows both, and lets it write them as one", async () => {
    const { root } = await repository();
    const record = async (env: Record<string, string>, text: string) => {
      const out = io(root);
      const args = ["record", "--kind", "decision", "--subject", "hooks/budget", "--text", text];
      expect(await runAgentMemoryCommand(args, out.value, env), out.stderr.join("")).toBe(0);
      return out.stdout.join("");
    };
    const first = "Keep each hook under its deadline; a miss keeps the previous checkpoint.";
    expect(await record(environment, first)).toMatch(/^Recorded decision on hooks\/budget/u);
    const other = "0f8a2c1e-9b7d-4e3f-8a6b-0123456789ab";
    await launchSession(agentId, {
      provider: "claude",
      id: other,
      conversation: `wsp_${"d".repeat(24)}`,
    });
    const otherEnvironment = { ...environment, CLAUDE_CODE_SESSION_ID: other };
    const second = "Measure hook time with process.cpuUsage, not only the wall clock.";
    const unseen = await record(otherEnvironment, second);
    expect(unseen).toContain(
      '"hooks/budget" holds 2 texts that different sessions wrote from the same base',
    );
    expect(unseen).toContain(`: ${first}`);
    expect((await stored(root)).memory[0]!.entry.unmerged).toHaveLength(1);
    // The command showed that session both texts, so its next write replaces them.
    expect(await record(otherEnvironment, `${first} ${second}`)).not.toContain("had not seen");
    const [after] = (await stored(root)).memory;
    expect(after!.entry.text).toBe(`${first} ${second}`);
    expect(after!.entry.unmerged).toBeUndefined();
  });
});

describe("an entry that reverses another (ADR-0726 decision 4)", () => {
  it("rests the entry --supersedes names, and refuses one that is not the agent's own", async () => {
    const { root } = await repository();
    const record = async (args: string[]) => {
      const out = io(root);
      const code = await runAgentMemoryCommand(
        ["record", "--kind", "decision", ...args, "--json"],
        out.value,
        environment,
      );
      return { code, out: out.stdout.join(""), err: out.stderr.join("") };
    };
    const earlier = await record(["--subject", "hooks/budget", "--text", "Give hooks 2 s each."]);
    const earlierId = (JSON.parse(earlier.out) as { itemId: string }).itemId;
    const refused = await record([
      "--subject",
      "hooks/time",
      "--text",
      "Measure hooks by CPU time.",
      "--supersedes",
      `memory_${"0".repeat(24)}`,
    ]);
    expect(refused.code).toBe(1);
    expect(refused.err).toContain("is not one of your own entries; nothing was recorded");
    expect((await stored(root)).memory).toHaveLength(1);
    const later = await record([
      "--subject",
      "hooks/time",
      "--text",
      "Measure hooks by CPU time, not the wall clock.",
      "--supersedes",
      earlierId,
    ]);
    expect(later.code, later.err).toBe(0);
    const laterId = (JSON.parse(later.out) as { itemId: string }).itemId;
    const memory = new Map((await stored(root)).memory.map((item) => [item.itemId, item.entry]));
    expect(memory.get(earlierId)!.dormant).toMatchObject({ reason: "superseded", by: laterId });
    expect(memory.get(laterId)!.dormant ?? null).toBeNull();
  });

  it("reports the new entry and what became of the old one when the old one moved meanwhile (Bora, #1245)", async () => {
    const { root } = await repository();
    const record = async (args: string[]) => {
      const out = io(root);
      const code = await runAgentMemoryCommand(
        ["record", "--kind", "decision", ...args],
        out.value,
        environment,
      );
      return { code, out: out.stdout.join(""), err: out.stderr.join("") };
    };
    await record(["--subject", "hooks/budget", "--text", "Give hooks 2 s each."]);
    const [earlier] = (await stored(root)).memory;
    const actual = await vi.importActual<typeof import("@lervo/repository-knowledge-runtime")>(
      "@lervo/repository-knowledge-runtime",
    );
    // Between the check and the rest, something else puts the old entry to rest.
    vi.mocked(findSupersededMemory).mockImplementationOnce(async (storage, input) => {
      const found = await actual.findSupersededMemory(storage, input);
      await actual.recordAgentMemory(storage, {
        entry: { ...found.entry, dormant: { reason: "retired", at: new Date().toISOString() } },
        checkEvidence: async () => ({ verdict: "verified" }),
      });
      return found;
    });
    const later = await record([
      "--subject",
      "hooks/time",
      "--text",
      "Measure hooks by CPU time, not the wall clock.",
      "--supersedes",
      earlier!.itemId,
    ]);
    expect(later.code, later.err).toBe(0);
    expect(later.out).toMatch(/^Recorded decision on hooks\/time as memory_/u);
    expect(later.out).toContain(`${earlier!.itemId} was already put to rest meanwhile`);
    const memory = new Map((await stored(root)).memory.map((item) => [item.entry.subject, item]));
    expect(memory.get("hooks/budget")!.entry.dormant).toMatchObject({ reason: "retired" });
    // The session was shown the new entry, so its next write on the subject starts from it.
    const seen = await readSeenMemory(root, {
      provider: "claude",
      providerSessionId: environment.CLAUDE_CODE_SESSION_ID!,
    });
    expect(seen.shown[memory.get("hooks/time")!.itemId]).toBe(
      memory.get("hooks/time")!.contentHash,
    );
  });
});

describe("a write in a session with subagents (ADR-0941)", () => {
  /** Another session keeps a text, then `given` holds it when this session writes the subject. */
  async function rewritten(given: "session" | "subagent" | "neither") {
    const { root } = await repository();
    const other = { ...environment, CLAUDE_CODE_SESSION_ID: `1${sessionOf(agentId).slice(1)}` };
    await launchSession(agentId, {
      provider: "claude",
      id: other.CLAUDE_CODE_SESSION_ID,
      conversation: `wsp_${"d".repeat(24)}`,
    });
    const record = async (text: string, env: Record<string, string>) => {
      const out = io(root);
      const args = ["record", "--kind", "decision", "--subject", "store/reader", "--text", text];
      expect(await runAgentMemoryCommand(args, out.value, env), out.stderr.join("")).toBe(0);
    };
    await record("Fold unknown kinds.", other);
    const [first] = (await stored(root)).memory;
    const holding = { [first!.itemId]: first!.contentHash };
    for (const context of ["session", "subagent"] as const)
      await writeTerminalKnowledgeSession(
        root,
        "claude",
        environment.CLAUDE_CODE_SESSION_ID!,
        { ...EMPTY_TERMINAL_KNOWLEDGE_SESSION, delivered: context === given ? holding : {} },
        new Date(),
        context === "session" ? null : knowledgeSubagentKey("sub-1"),
      );
    await record("Refuse unknown kinds.", environment);
    return (await stored(root)).memory.map(({ entry }) => [
      entry.text,
      (entry.unmerged ?? []).map((text) => text.text),
    ]);
  }

  it.each(["session", "subagent"] as const)(
    "replaces the text its %s's context was given",
    async (given) => {
      expect(await rewritten(given)).toEqual([["Refuse unknown kinds.", []]]);
    },
  );

  it("keeps both texts when no context of the session was given the first", async () => {
    expect(await rewritten("neither")).toEqual([
      ["Refuse unknown kinds.", ["Fold unknown kinds."]],
    ]);
  });
});

/** The file the lessons below are about: a path nothing is at is refused (pli_86f36fb3). */
async function lessonFile(root: string): Promise<void> {
  await mkdir(join(root, "apps/cli/src"), { recursive: true });
  await writeFile(join(root, "apps/cli/src/work-words-store.ts"), "");
}

describe("a lesson kept with a work command (ADR-0726 decision 1)", () => {
  it("starts a subject from its paths, keeps a text the session has not seen beside its own, and replaces only its own text of one it has", async () => {
    const { root } = await repository();
    await lessonFile(root);
    const storage = await openKnowledgeStoreStorage(root, { home: stateDirectory });
    try {
      const base = {
        paths: ["apps/cli/src/work-words-store.ts"],
        commit: null,
        record: {
          itemId: "pli_0123456789abcdef01234567",
          title: "Keep the exchanged words",
          doneWhen: "A compacted session sees them",
        },
        agent: { agentId, workspaceId: `wsp_${"a".repeat(24)}` },
        sessionDigest: sha256("claude\0session"),
        seen: NOTHING_SEEN,
        repositoryRoot: root,
        storage,
        readPlanLedger: (() => {
          throw new Error("no plan reference is named");
        }) as never,
        now: new Date("2026-12-06T03:00:00.000Z"),
      };
      const first =
        "writePrivateJsonFile indents JSON; measure the bytes you write, not a compact copy.";
      const started = await keepLearned({ ...base, text: first });
      expect(started.line).toMatch(
        /^Kept what you learned as your lesson "apps\/cli\/src" \(memory_[^)]+\)\.$/u,
      );
      const [kept] = (await readAgentMemory(storage, agentId)).entries;
      expect(started.shown).toEqual({ itemId: kept!.itemId, contentHash: kept!.contentHash });
      expect(kept!.entry).toMatchObject({
        subject: "apps/cli/src",
        kind: "decision",
        text: first,
        scope: { paths: ["apps/cli/src/work-words-store.ts"] },
      });
      // Paths alone never replace it, even in a session that saw it, as a hook delivers it: the
      // reply shows its text and asks for a subject (pli_c7f6360a).
      const second =
        "Count bytes in UTF-8: Korean takes three bytes a character, so bound files in bytes.";
      const byPaths = await keepLearned({
        ...base,
        text: second,
        seen: { shown: {}, delivered: [{ [kept!.itemId]: kept!.contentHash }] },
      });
      expect(byPaths.line).toContain(
        'your lesson "apps/cli/src" is on the same files (apps/cli/src/work-words-store.ts)',
      );
      expect(byPaths.line).toContain(`Its text now:\n${first}`);
      expect((await readAgentMemory(storage, agentId)).entries[0]!.entry.text).toBe(first);
      // Another session never saw that lesson: named, its text is kept beside, and the reply shows both.
      const unseen = await keepLearned({
        ...base,
        text: second,
        subject: "apps/cli/src",
        sessionDigest: sha256("claude\0other"),
      });
      expect(unseen.line).toContain(
        '"apps/cli/src" holds 2 texts that different sessions wrote from the same base',
      );
      expect(unseen.line).toContain(`- yours: ${second}`);
      expect(unseen.line).toContain(first);
      const both = (await readAgentMemory(storage, agentId)).entries;
      expect(both).toHaveLength(1);
      expect(both[0]!.entry.text).toBe(second);
      expect(both[0]!.entry.unmerged).toEqual([
        expect.objectContaining({ text: first, sessionDigest: sha256("claude\0session") }),
      ]);
      // The first session writes again from the version that shows both. Its lesson replaces only
      // that session's own text, though the version's own is the other session's: that text stays
      // beside, and the reply says how to write them as one (#1243's real run; Bora, #1370).
      const seen = { shown: { [both[0]!.itemId]: both[0]!.contentHash }, delivered: [] };
      const third = "Bound each state file by bytes before it is written, never after.";
      const lesson = await keepLearned({ ...base, text: third, subject: "apps/cli/src", seen });
      expect(lesson.line).toContain(`- yours: ${third}`);
      expect(lesson.line).toContain(second);
      expect(lesson.line).not.toContain(first);
      expect(lesson.line).toContain("lervo agent memory record --kind decision");
      const kept3 = (await readAgentMemory(storage, agentId)).entries;
      expect(kept3[0]!.entry.text).toBe(third);
      expect(kept3[0]!.entry.unmerged).toEqual([
        expect.objectContaining({ text: second, sessionDigest: sha256("claude\0other") }),
      ]);
      // The merge the line names, written from that version, replaces every text, and the mark clears.
      const { unmerged: _kept, ...entry } = kept3[0]!.entry;
      await recordAgentMemory(storage, {
        entry: { ...entry, text: `${second} ${third}` },
        checkEvidence: async () => ({ verdict: "verified" }),
        expectedContentHash: kept3[0]!.contentHash,
        ifBaseMoved: "keep_both",
      });
      const after = (await readAgentMemory(storage, agentId)).entries;
      expect(after).toHaveLength(1);
      expect(after[0]!.entry.text).toBe(`${second} ${third}`);
      expect(after[0]!.entry.unmerged).toBeUndefined();
    } finally {
      await storage.close();
    }
  });

  it("never writes over a dormant lesson on the subject, nor over one another session just made (Orin, #1240)", async () => {
    const { root } = await repository();
    await lessonFile(root);
    const storage = await openKnowledgeStoreStorage(root, { home: stateDirectory });
    try {
      const entry = {
        schemaVersion: 1 as const,
        agentId,
        workspaceId: `wsp_${"a".repeat(24)}`,
        subject: "apps/cli/src",
        // Lervo named it from its paths, so a lesson on those files may reach it (#1381).
        subjectFrom: "paths" as const,
        kind: "decision" as const,
        text: "An old lesson on these files that evidence put to rest, kept in its history.",
        scope: { paths: ["apps/cli/src/work-words-store.ts"], actions: [] },
        source: {
          origin: "agent_record" as const,
          sessionDigest: sha256("claude\0other"),
          workDigest: null,
          evidence: [],
        },
        anchors: [],
        closesOn: [],
        waitsOn: null,
        level: "agent" as const,
        recordedAt: "2026-12-06T02:00:00.000Z",
        dormant: { reason: "retired" as const, at: "2026-12-06T02:30:00.000Z" },
      };
      const check = () => Promise.resolve(null) as never;
      await recordAgentMemory(storage, { entry, checkEvidence: check });
      const request = {
        text: "Measure the bytes you write, never a compact copy of what you write.",
        paths: ["apps/cli/src/work-words-store.ts"],
        commit: null,
        record: { itemId: "pli_0123456789abcdef01234567", title: "Keep words", doneWhen: "Kept" },
        agent: { agentId, workspaceId: `wsp_${"a".repeat(24)}` },
        sessionDigest: sha256("claude\0session"),
        seen: NOTHING_SEEN,
        repositoryRoot: root,
        storage,
        readPlanLedger: (() => undefined) as never,
        now: new Date("2026-12-06T03:00:00.000Z"),
      };
      // By its paths, the resting lesson is refused as the subject they name (pli_c7f6360a).
      expect((await keepLearned(request)).line).toContain(
        'your lesson "apps/cli/src" is on the same files',
      );
      // Named, it is still never replaced unseen.
      const said = await keepLearned({ ...request, subject: "apps/cli/src" });
      expect(said.line).toContain(
        'your lesson "apps/cli/src" (dormant) holds text this session had not seen',
      );
      expect((await readAgentMemory(storage, agentId)).entries[0]!.entry.text).toBe(entry.text);
      // A null base means "does not exist yet": a subject another session made meanwhile is kept.
      await expect(
        recordAgentMemory(storage, {
          entry: { ...entry, dormant: null, text: "Another session's text, written first." },
          checkEvidence: check,
          expectedContentHash: null,
        }),
      ).rejects.toMatchObject({ code: "agent_memory_superseded" });
      const fresh = { ...entry, subject: "host/hooks", dormant: null };
      expect(
        await recordAgentMemory(storage, {
          entry: fresh,
          checkEvidence: check,
          expectedContentHash: null,
        }),
      ).toMatchObject({ outcome: "recorded" });
    } finally {
      await storage.close();
    }
  });
});

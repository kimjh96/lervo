import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { openKnowledgeStoreStorage } from "@lervo/project-storage";
import {
  listQueuedInstructionCaptures,
  readAgentMemory,
  readKnowledgeStore,
} from "@lervo/repository-knowledge-runtime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { runAgentCommand } from "../src/agent-command.js";
import { runAgentMemoryCommand } from "../src/agent-memory-command.js";
import { runAgentMemoryPromoteCommand } from "../src/agent-memory-promote-command.js";
import { runEventContractCommand } from "../src/event-contract-command.js";
import type { CliIo } from "../src/types.js";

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
  environment = { LERVO_AGENT_ID: agentId, LERVO_CONVERSATION_ID: `wsp_${"d".repeat(24)}` };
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
      },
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

  it("records only as the calling agent, registered, and never from the owner's terminal", async () => {
    const { root } = await repository();
    const args = ["record", "--kind", "decision", "--subject", "x", "--text", "y"];
    const refused = async (environment: Record<string, string>, extra: string[] = []) => {
      const output = io(root);
      expect(await runAgentMemoryCommand([...args, ...extra], output.value, environment)).toBe(1);
      return output.stderr.join("");
    };
    // The owner's terminal names no agent, so it records none, even naming one.
    expect(await refused({}, ["--agent", agentId])).toContain("agent_not_caller");
    // An agent never writes another agent's memory.
    expect(await refused(environment, ["--agent", `agt_${"e".repeat(24)}`])).toContain(
      "agent_not_caller",
    );
    // An identity no agent of the project holds records nothing.
    expect(await refused({ LERVO_AGENT_ID: `agt_${"e".repeat(24)}` })).toContain(
      "agent_not_registered",
    );
    expect((await stored(root)).version).toBe(0);
    vi.stubEnv("LERVO_AGENT_ID", agentId);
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
          "pr:o/r#888",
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

  it("promotes a memory entry to owner-rule capture, its text as the owner's turn", async () => {
    const { root } = await repository();
    const recorded = io(root);
    expect(
      await runAgentMemoryCommand(
        [
          "record",
          "--kind",
          "feedback",
          "--subject",
          "merge/ask-first",
          "--text",
          "Ask before merging.",
          "--json",
        ],
        recorded.value,
        environment,
      ),
    ).toBe(0);
    const { itemId } = JSON.parse(recorded.stdout.join("")) as { itemId: string };
    const promoted = io(root);
    expect(await runAgentMemoryPromoteCommand(["promote", itemId], promoted.value)).toBe(0);
    expect(promoted.stdout.join("")).toContain("as a rule for every agent");
    expect(await listQueuedInstructionCaptures(root)).toEqual([
      expect.objectContaining({
        ownerTurn: "Ask before merging.",
        conversation: null,
        retained: true,
      }),
    ]);
    const missing = io(root);
    expect(
      await runAgentMemoryPromoteCommand(["promote", `memory_${"0".repeat(24)}`], missing.value),
    ).toBe(1);
    const retired = io(root);
    expect(await runAgentMemoryPromoteCommand(["retire", itemId], retired.value)).toBe(0);
    expect((await stored(root)).memory[0]?.entry.dormant).toMatchObject({ reason: "retired" });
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

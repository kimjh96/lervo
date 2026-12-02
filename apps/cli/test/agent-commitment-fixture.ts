// A repository for the ADR-0696 commitment tests: a Git checkout whose event writer is activated
// at a schema, with two hired agents, and the environment an agent's session runs commands in.
import { execFile } from "node:child_process";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";

import {
  openKnowledgeStoreStorage,
  resolveRepositoryCoordinationHome,
} from "@lervo/project-storage";
import { sha256, type AgentMemoryWait } from "@lervo/repository-knowledge";
import { readAgentMemory, recordAgentMemory } from "@lervo/repository-knowledge-runtime";
import { afterEach, beforeEach, expect } from "vitest";

import { runAgentCommand } from "../src/agent-command.js";
import { runAgentCommitmentCommand } from "../src/agent-commitment-command.js";
import { runEventContractCommand } from "../src/event-contract-command.js";
import { hostedLaunchRecordsPath, recordHostedLaunch } from "../src/hosted-launch-records.js";
import { runCli } from "../src/main.js";
import type { CliIo } from "../src/types.js";

const execute = promisify(execFile);
const roots: string[] = [];
let stateDirectory = "";

/** The state directory of the running test: the knowledge store and host files live there. */
export const commitmentStateDirectory = () => stateDirectory;

/**
 * Gives each test its own Lervo state directory, and keeps the running session's agent identity
 * out of it: the fixture hires as the owner.
 */
export function useCommitmentFixture(): void {
  const configured = process.env.LERVO_USER_STATE_DIRECTORY;
  const sessionAgent = process.env.LERVO_AGENT_ID;
  beforeEach(async () => {
    delete process.env.LERVO_AGENT_ID;
    stateDirectory = await realpath(await mkdtemp(resolve(tmpdir(), "lervo-commitment-state-")));
    roots.push(stateDirectory);
    process.env.LERVO_USER_STATE_DIRECTORY = stateDirectory;
  });
  afterEach(async () => {
    if (sessionAgent !== undefined) process.env.LERVO_AGENT_ID = sessionAgent;
    if (configured === undefined) delete process.env.LERVO_USER_STATE_DIRECTORY;
    else process.env.LERVO_USER_STATE_DIRECTORY = configured;
    await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
  });
}

export function io(root: string, stdin = "") {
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

/** A committed repository whose writer is activated at `schema`, with two hired agents. */
export async function repository(schema: 20 | 21 | 22 = 21) {
  const root = await realpath(await mkdtemp(resolve(tmpdir(), "lervo-commitment-repository-")));
  roots.push(root);
  const git = (...args: string[]) =>
    execute("git", ["-C", root, "-c", "user.name=T", "-c", "user.email=t@lervo.invalid", ...args]);
  await git("init", "-q", "-b", "main");
  expect(await runCli(["init", "--root", root, "--name", "commitments"], io(root).value)).toBe(0);
  // The workforce lives in the Git common directory once the checkout is a repository.
  await resolveRepositoryCoordinationHome(root);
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
  const hire = async () => {
    const hired = io(root);
    expect(
      await runAgentCommand(["hire", "--role", "developer", "--write", "--json"], hired.value),
      hired.stderr.join(""),
    ).toBe(0);
    return (JSON.parse(hired.stdout.join("")) as { agentId: string }).agentId;
  };
  const juno = await hire();
  const orin = await hire();
  await launchSession(juno);
  await launchSession(orin);
  return { root, commit: (await git("rev-parse", "HEAD")).stdout.trim(), juno, orin };
}

/** An agent's current memory entries. */
export async function memory(root: string, agentId: string) {
  const storage = await openKnowledgeStoreStorage(root, { home: stateDirectory });
  try {
    return (await readAgentMemory(storage, agentId)).entries.map((stored) => stored.entry);
  } finally {
    await storage.close();
  }
}

/**
 * Writes what the resident's capture writes after a turn ended: a `turn_capture` commitment of
 * `agentId` on `subject`, with no anchor to close it and `waitsOn` (none by default). The turn's
 * `Stop` already passed, so nothing in that turn saw it.
 */
export async function captureCommitment(
  root: string,
  agentId: string,
  subject: string,
  /** `turn` names the turn it came from, so a later capture of the same work is a new version. */
  options: { waitsOn?: AgentMemoryWait | null; recordedAt?: Date; turn?: string } = {},
) {
  const storage = await openKnowledgeStoreStorage(root, { home: stateDirectory });
  try {
    return await recordAgentMemory(storage, {
      entry: {
        schemaVersion: 1,
        agentId,
        workspaceId: CONVERSATION,
        subject,
        kind: "commitment",
        text: `Finish ${subject}.`,
        scope: { paths: [], actions: [] },
        source: {
          origin: "turn_capture",
          sessionDigest: sha256(sessionOf(agentId)),
          workDigest: sha256(
            `turn:${subject}${options.turn === undefined ? "" : `:${options.turn}`}`,
          ),
          evidence: [],
        },
        anchors: [],
        closesOn: [],
        waitsOn: options.waitsOn ?? null,
        level: "agent",
        recordedAt: (options.recordedAt ?? new Date()).toISOString(),
      },
      checkEvidence: async () => ({ verdict: "verified" }),
    });
  } finally {
    await storage.close();
  }
}

export const CONVERSATION = `wsp_${"d".repeat(24)}`;

/** A provider session ID for `agentId`, the same each time it is asked. */
export const sessionOf = (agentId: string) => `0f8a2c1e-9b7d-4e3f-8a6b-${agentId.slice(-12)}`;

/** Records the hosted launch of `agentId`'s Claude session, which names the agent it runs as. */
export async function launchSession(agentId: string, provider = "claude"): Promise<string> {
  const sessionId = sessionOf(agentId);
  await recordHostedLaunch(
    hostedLaunchRecordsPath({ LERVO_USER_STATE_DIRECTORY: stateDirectory }),
    {
      schemaVersion: 1,
      workspaceId: CONVERSATION,
      sessionId,
      provider,
      projectId: "prj_commitmentcmd1",
      branch: "lervo/commitments",
      conversationMode: "native",
      argumentDigest: `sha256:${"0".repeat(64)}`,
      settingsDigest: null,
      mcpConfigDigest: null,
      preparedAt: new Date().toISOString(),
      agentId,
    },
  );
  return sessionId;
}

/** The environment of `agentId`'s hosted Claude session; `launchSession` records its launch. */
export function caller(agentId: string): NodeJS.ProcessEnv {
  return {
    LERVO_AGENT_ID: agentId,
    LERVO_CONVERSATION_ID: CONVERSATION,
    LERVO_USER_STATE_DIRECTORY: stateDirectory,
    CLAUDE_CODE_SESSION_ID: sessionOf(agentId),
  };
}

/** Runs `lervo agent commitment` with `--json`; its exit code and parsed output. */
export async function run(root: string, args: string[], environment: NodeJS.ProcessEnv) {
  const result = io(root);
  const code = await runAgentCommitmentCommand([...args, "--json"], result.value, environment);
  const output = result.stdout.join("");
  return { code, output: output === "" ? null : (JSON.parse(output) as Record<string, unknown>) };
}

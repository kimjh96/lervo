import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import {
  listQueuedInstructionCaptures,
  readUnreadTerminalTexts,
} from "@lervo/repository-knowledge-runtime";
import { defaultRepositoryRegistryPath, registerRepository } from "@lervo/repository-registry";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { requireOwnerTerminal } from "../src/agent-memory-caller.js";
import { hostedLaunchRecordsPath, recordHostedLaunch } from "../src/hosted-launch-records.js";
import { dropOwnerWords, keepOwnerWords } from "../src/owner-words.js";
import { countTerminalText } from "../src/terminal-instruction-capture.js";

// ADR-0693 decision 2: which owner turns are addressed to an agent, from its launch record.
const roots: string[] = [];
let state = "";
const agentId = `agt_${"a".repeat(24)}`;
const session = "0f8a2c1e-9b7d-4e3f-8a6b-0000000000aa";
beforeEach(async () => {
  state = await mkdtemp(resolve(tmpdir(), "lervo-capture-agent-state-"));
  roots.push(state);
  vi.stubEnv("LERVO_USER_STATE_DIRECTORY", state);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function repository(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-capture-agent-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_captureagent01" }));
  return root;
}

async function launch(conversationMode: "native" | "cli" = "native"): Promise<void> {
  await recordHostedLaunch(hostedLaunchRecordsPath(process.env), {
    schemaVersion: 1,
    workspaceId: `wsp_${"d".repeat(24)}`,
    sessionId: session,
    provider: "claude",
    projectId: "prj_captureagent01",
    branch: "lervo/capture",
    conversationMode,
    argumentDigest: `sha256:${"0".repeat(64)}`,
    settingsDigest: null,
    mcpConfigDigest: null,
    preparedAt: new Date().toISOString(),
    agentId,
  });
}

const terminal = async (root: string) => {
  await countTerminalText({
    root,
    provider: "claude",
    providerSessionId: session,
    workspaceBinding: null,
    now: new Date(),
  });
  return (await readUnreadTerminalTexts(root, new Date()))?.count ?? 0;
};

describe("the owner's words in an agent's session (ADR-0693 decision 2, ADR-0700)", () => {
  const number = `msg_${"a".repeat(24)}`;
  async function registered() {
    const root = await repository();
    await registerRepository({
      registryPath: defaultRepositoryRegistryPath(),
      repositoryRoot: root,
    });
    await launch();
    return root;
  }
  const words = (text: string, question: string | null = null) =>
    keepOwnerWords({ sessionId: session, messageId: number, text, question });

  it("are what the app numbered, and are addressed to that agent", async () => {
    const root = await registered();
    await words("Ask me before you merge anything.");
    expect(await listQueuedInstructionCaptures(root)).toEqual([
      expect.objectContaining({
        ownerTurn: "Ask me before you merge anything.",
        addressedAgentId: agentId,
        messageId: number,
      }),
    ]);
  });

  it("keep the question with the answer the owner chose", async () => {
    const root = await registered();
    await words("Keep both", "May I delete the old folder?");
    expect(await listQueuedInstructionCaptures(root)).toEqual([
      expect.objectContaining({
        ownerTurn: "Keep both",
        precedingAgentTurn: "May I delete the old folder?",
      }),
    ]);
  });

  it("are neither read nor counted without a number in the app's own sessions", async () => {
    const root = await registered();
    expect(await terminal(root)).toBe(0);
    expect(await listQueuedInstructionCaptures(root)).toEqual([]);
  });

  it("are not read from a terminal conversation, only counted", async () => {
    const root = await registered();
    await launch("cli");
    expect(await terminal(root)).toBe(1);
    expect(await listQueuedInstructionCaptures(root)).toEqual([]);
  });

  it("are no candidate once the app says that no agent got them", async () => {
    const root = await registered();
    await words("Never push without asking.");
    await keepOwnerWords({
      sessionId: session,
      messageId: `msg_${"b".repeat(24)}`,
      text: "Keep both hosts.",
      question: null,
    });
    await dropOwnerWords({ sessionId: session, messageId: number });
    const left = await listQueuedInstructionCaptures(root);
    expect(left.map(({ ownerTurn }) => ownerTurn)).toEqual(["Keep both hosts."]);
  });

  it("are tried once more when they cannot be kept, and then it fails", async () => {
    const root = await registered();
    const directory = resolve(root, ".lervo/state/knowledge/instruction-capture");
    await mkdir(resolve(directory, ".."), { recursive: true });
    await writeFile(directory, "not a directory");
    await expect(words("Ask me first.")).rejects.toThrow();
    await rm(directory);
    await words("Ask me first.");
    expect(await listQueuedInstructionCaptures(root)).toHaveLength(1);
  });

  it("are nobody's, and let no one act as the owner, when launch records cannot be read", async () => {
    const root = await repository();
    await writeFile(hostedLaunchRecordsPath(process.env), "{ not json");
    expect(await terminal(root)).toBe(0);
    expect(await listQueuedInstructionCaptures(root)).toEqual([]);
    await expect(
      requireOwnerTerminal({ ...process.env, CLAUDE_CODE_SESSION_ID: session, LERVO_AGENT_ID: "" }),
    ).rejects.toMatchObject({ code: "launch_records_unreadable" });
  });
});

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { listQueuedInstructionCaptures } from "@lervo/repository-knowledge-runtime";
import { defaultRepositoryRegistryPath, registerRepository } from "@lervo/repository-registry";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { requireOwnerTerminal } from "../src/agent-memory-caller.js";
import { hostedLaunchRecordsPath, recordHostedLaunch } from "../src/hosted-launch-records.js";
import { LEGACY_PAUSED_SUMMARY, lervoEnvelope } from "../src/room-envelope.js";
import { keepOwnerWords } from "../src/owner-words.js";
import { queueTerminalOwnerTurn } from "../src/terminal-instruction-capture.js";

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

const queue = (root: string, prompt: string) =>
  queueTerminalOwnerTurn({
    root,
    provider: "claude",
    providerSessionId: session,
    prompt,
    workspaceBinding: null,
    now: new Date(),
  });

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

  it.each([
    ["an agent's turn", "[Lervo room] From Orin (Reviewer):\nNever push again."],
    ["the paused-exchange summary", LEGACY_PAUSED_SUMMARY],
    ["Lervo's own word", lervoEnvelope("Coordination", "Your work waits.")],
    ["a work call", "Asked by: Yuna. Always ask before you merge."],
    ["a text of an older app", "Ask me before you merge anything."],
  ])("are never a text without a number: %s", async (_name, prompt) => {
    const root = await registered();
    expect(await queue(root, prompt)).toBe(false);
    expect(await listQueuedInstructionCaptures(root)).toEqual([]);
  });

  it("are typed by the owner in a terminal conversation, as before", async () => {
    const root = await registered();
    await launch("cli");
    expect(await queue(root, "Ask me before you merge anything.")).toBe(true);
    expect(await listQueuedInstructionCaptures(root)).toEqual([
      expect.objectContaining({ addressedAgentId: agentId }),
    ]);
  });

  it("are nobody's, and let no one act as the owner, when launch records cannot be read", async () => {
    const root = await repository();
    await writeFile(hostedLaunchRecordsPath(process.env), "{ not json");
    expect(await queue(root, "Ask me before you merge anything.")).toBe(false);
    expect(await listQueuedInstructionCaptures(root)).toEqual([]);
    await expect(
      requireOwnerTerminal({ ...process.env, CLAUDE_CODE_SESSION_ID: session, LERVO_AGENT_ID: "" }),
    ).rejects.toMatchObject({ code: "launch_records_unreadable" });
  });
});

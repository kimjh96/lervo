import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { listQueuedInstructionCaptures } from "@lervo/repository-knowledge-runtime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { requireOwnerTerminal } from "../src/agent-memory-caller.js";
import { hostedLaunchRecordsPath, recordHostedLaunch } from "../src/hosted-launch-records.js";
import { LEGACY_PAUSED_SUMMARY, lervoEnvelope } from "../src/room-envelope.js";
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

async function launch(): Promise<void> {
  await recordHostedLaunch(hostedLaunchRecordsPath(process.env), {
    schemaVersion: 1,
    workspaceId: `wsp_${"d".repeat(24)}`,
    sessionId: session,
    provider: "claude",
    projectId: "prj_captureagent01",
    branch: "lervo/capture",
    conversationMode: "native",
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

describe("owner turns addressed to an agent (ADR-0693 decision 2)", () => {
  it("addresses a turn typed into an agent's own session to that agent", async () => {
    const root = await repository();
    await launch();
    expect(await queue(root, "Ask me before you merge anything.")).toBe(true);
    expect(await listQueuedInstructionCaptures(root)).toEqual([
      expect.objectContaining({ addressedAgentId: agentId }),
    ]);
  });

  it("never addresses a turn another agent or Lervo delivered", async () => {
    const root = await repository();
    await launch();
    const envelope =
      "[Lervo room] From Orin (Adversarial Reviewer):\nYou pushed without running tests; don't.";
    expect(await queue(root, envelope)).toBe(true);
    const [queued] = await listQueuedInstructionCaptures(root);
    expect(queued?.addressedAgentId).toBeUndefined();
  });

  it("never addresses Lervo's paused-exchange summary", async () => {
    const root = await repository();
    await launch();
    expect(await queue(root, LEGACY_PAUSED_SUMMARY)).toBe(true);
    const [queued] = await listQueuedInstructionCaptures(root);
    expect(queued?.addressedAgentId).toBeUndefined();
  });

  it("never addresses Lervo's own word", async () => {
    const root = await repository();
    await launch();
    expect(await queue(root, lervoEnvelope("Coordination", "Your work waits."))).toBe(true);
    const [queued] = await listQueuedInstructionCaptures(root);
    expect(queued?.addressedAgentId).toBeUndefined();
  });

  it("addresses nothing, and lets no one act as the owner, when launch records cannot be read", async () => {
    const root = await repository();
    await writeFile(hostedLaunchRecordsPath(process.env), "{ not json");
    expect(await queue(root, "Ask me before you merge anything.")).toBe(true);
    const [queued] = await listQueuedInstructionCaptures(root);
    expect(queued?.addressedAgentId).toBeUndefined();
    await expect(
      requireOwnerTerminal({ ...process.env, CLAUDE_CODE_SESSION_ID: session, LERVO_AGENT_ID: "" }),
    ).rejects.toMatchObject({ code: "launch_records_unreadable" });
  });
});

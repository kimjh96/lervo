// ADR-1073: what `PreCompact` tells the provider's summary, and for whom it says nothing.
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { COMPACTION_INSTRUCTION, compactionInstruction } from "../src/compaction-instruction.js";
import { hostedLaunchRecordsPath, recordHostedLaunch } from "../src/hosted-launch-records.js";
import { readSessionCheckpoints } from "../src/session-checkpoint.js";
import { answerPreCompact } from "../src/terminal-checkpoint-hook.js";

const agentId = `agt_${"a".repeat(24)}`;
const agent = { status: "agent", agent: { agentId, conversationId: null } } as const;
let root = "";

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "lervo-compaction-"));
  await mkdir(join(root, ".git"));
  await mkdir(join(root, ".lervo"));
  await writeFile(join(root, ".lervo", "project.yaml"), "");
  vi.stubEnv("LERVO_USER_STATE_DIRECTORY", join(root, "state"));
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

async function launched(sessionId: string, agent?: string): Promise<void> {
  await recordHostedLaunch(hostedLaunchRecordsPath(), {
    schemaVersion: 1,
    workspaceId: `wsp_${"b".repeat(24)}`,
    sessionId,
    provider: "claude",
    projectId: "prj_compaction0001",
    branch: "lervo/compaction",
    conversationMode: "native",
    argumentDigest: `sha256:${"0".repeat(64)}`,
    settingsDigest: null,
    mcpConfigDigest: null,
    preparedAt: new Date().toISOString(),
    ...(agent === undefined ? {} : { agentId: agent }),
  });
}

async function compacting(sessionId: string, subagentId?: string): Promise<string> {
  const output: string[] = [];
  const io = { cwd: root, stdout: (text: string) => void output.push(text), stderr: () => {} };
  const input = {
    event: "PreCompact" as const,
    providerSessionId: sessionId,
    trigger: "auto" as const,
    ...(subagentId === undefined ? {} : { subagentId }),
  };
  expect(await answerPreCompact(io, "claude", input, performance.now())).toBe(0);
  return output.join("");
}

describe("the decision", () => {
  it("is the instruction only for an agent's session of a provider that takes one", () => {
    expect(compactionInstruction("claude", agent)).toBe(COMPACTION_INSTRUCTION);
    expect(compactionInstruction("codex", agent)).toBeNull();
    expect(compactionInstruction("another", agent)).toBeNull();
    expect(compactionInstruction("claude", { status: "none" })).toBeNull();
    expect(compactionInstruction("claude", { status: "unreadable" })).toBeNull();
  });
});

describe("a PreCompact answer", () => {
  it("asks an agent's session for a summary that says each thing once, and keeps its checkpoint", async () => {
    await launched("session-agent", agentId);
    expect(await compacting("session-agent")).toBe(`${COMPACTION_INSTRUCTION}\n`);
    expect(await readSessionCheckpoints()).toMatchObject([
      { sessionId: "session-agent", agentId, trigger: "pre_compact" },
    ]);
  });

  it("says nothing to the owner's own session, and still keeps its checkpoint", async () => {
    await launched("session-owner");
    expect(await compacting("session-owner")).toBe("");
    expect(await readSessionCheckpoints()).toHaveLength(1);
  });

  it("says nothing to a subagent of an agent's session, and keeps nothing", async () => {
    await launched("session-agent", agentId);
    expect(await compacting("session-agent", "sub-1")).toBe("");
    expect(await readSessionCheckpoints()).toHaveLength(0);
  });

  it("says nothing when the launch records do not read", async () => {
    const path = hostedLaunchRecordsPath();
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, "{ not json");
    expect(await compacting("session-agent")).toBe("");
  });
});

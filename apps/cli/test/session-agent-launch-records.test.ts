import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { hostedLaunchRecordsPath, recordHostedLaunch } from "../src/hosted-launch-records.js";
import { commandProviderSession, lookUpSessionAgent } from "../src/session-agent.js";

const AGENT = `agt_${"a".repeat(24)}`;
const CONVERSATION = `wsp_${"b".repeat(24)}`;
let environment: NodeJS.ProcessEnv = {};

beforeEach(async () => {
  environment = {
    LERVO_USER_STATE_DIRECTORY: await mkdtemp(resolve(tmpdir(), "lervo-session-agent-")),
  };
});
afterEach(async () => {
  await rm(environment.LERVO_USER_STATE_DIRECTORY!, { recursive: true, force: true });
});

async function launch(sessionId: string, agentId?: string): Promise<void> {
  await recordHostedLaunch(hostedLaunchRecordsPath(environment), {
    schemaVersion: 1,
    workspaceId: CONVERSATION,
    sessionId,
    provider: "claude",
    projectId: "prj_sessionagent01",
    branch: "lervo/session-agent",
    conversationMode: "native",
    argumentDigest: `sha256:${"0".repeat(64)}`,
    settingsDigest: null,
    mcpConfigDigest: null,
    preparedAt: new Date().toISOString(),
    ...(agentId === undefined ? {} : { agentId }),
  });
}

describe("lookUpSessionAgent (ADR-0696 part 1)", () => {
  it("names the agent and conversation of the session's launch record", async () => {
    await launch("session-a", AGENT);
    expect(await lookUpSessionAgent("claude", "session-a", environment)).toEqual({
      status: "agent",
      agent: { agentId: AGENT, conversationId: CONVERSATION },
    });
    // Another provider's session with the same ID is not this one.
    expect(await lookUpSessionAgent("codex", "session-a", environment)).toEqual({ status: "none" });
  });

  it("finds no agent without a record file, a record, or an agent in the record", async () => {
    expect(await lookUpSessionAgent("claude", "session-a", environment)).toEqual({
      status: "none",
    });
    await launch("session-owner");
    expect(await lookUpSessionAgent("claude", "session-owner", environment)).toEqual({
      status: "none",
    });
    expect(await lookUpSessionAgent("claude", "session-a", environment)).toEqual({
      status: "none",
    });
  });

  it("reports corrupt, oversized, or misshapen launch records as unreadable, never as none", async () => {
    const path = hostedLaunchRecordsPath(environment);
    await launch("session-a", AGENT);
    for (const bytes of [
      "{ not json",
      "null",
      '{"records":{}}',
      // The session's own newest record is malformed, so it may be an agent's.
      `{"records":[{"sessionId":"session-a","provider":"claude","agentId":"${AGENT}"}]}`,
      `{"records":${JSON.stringify("x".repeat(1024 * 1024))}}`,
    ]) {
      await writeFile(path, bytes);
      expect(await lookUpSessionAgent("claude", "session-a", environment)).toEqual({
        status: "unreadable",
      });
    }
  });
});

describe("commandProviderSession", () => {
  it("takes the session the command's provider names, or none", () => {
    expect(commandProviderSession({ CLAUDE_CODE_SESSION_ID: "s" })).toEqual({
      provider: "claude",
      providerSessionId: "s",
    });
    expect(commandProviderSession({ CODEX_THREAD_ID: "t" })).toEqual({
      provider: "codex",
      providerSessionId: "t",
    });
    expect(commandProviderSession({ CLAUDE_CODE_SESSION_ID: "" })).toBeNull();
    expect(commandProviderSession({})).toBeNull();
  });
});

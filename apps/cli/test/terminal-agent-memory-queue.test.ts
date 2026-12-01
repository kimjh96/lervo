import { appendFile, writeFile } from "node:fs/promises";

import { listAgentMemoryTurns } from "@lervo/repository-knowledge-runtime";
import { expect, it } from "vitest";

import { agentMemoryUnattributedAttentionItems } from "../src/agent-memory-unattributed-attention.js";
import { memorySessionAgent, readAgentMemoryUnattributed } from "../src/memory-session-agent.js";
import { hostedLaunchRecordsPath, recordHostedLaunch } from "../src/hosted-launch-records.js";
import { fixture, now, skillLine } from "./terminal-native-skill-fixture.js";

// ADR-0693: an agent's Stop queues its turn for memory capture as the agent its session's launch
// record names. A served Stop runs with the context server's environment, which may name whichever
// agent started the server, or none; the owner's terminal queues nothing.
const juno = `agt_${"a".repeat(24)}`;
const orin = `agt_${"c".repeat(24)}`;
const orinConversation = `wsp_${"b".repeat(24)}`;

/** Records the hosted launch of the fixture's session (`session`), for `agentId` or for none. */
async function launch(userState: string, agentId?: string): Promise<void> {
  await recordHostedLaunch(hostedLaunchRecordsPath({ LERVO_USER_STATE_DIRECTORY: userState }), {
    schemaVersion: 1,
    workspaceId: orinConversation,
    sessionId: "session",
    provider: "claude",
    projectId: "prj_agentmemoryq01",
    branch: "lervo/agent-memory",
    conversationMode: "native",
    argumentDigest: `sha256:${"0".repeat(64)}`,
    settingsDigest: null,
    mcpConfigDigest: null,
    preparedAt: now.toISOString(),
    ...(agentId === undefined ? {} : { agentId }),
  });
}

/** The environment of a context server started from Juno's session; it forwards no agent. */
const servedBy = (userState: string, agent: string | null): NodeJS.ProcessEnv => ({
  LERVO_USER_STATE_DIRECTORY: userState,
  ...(agent === null
    ? {}
    : { LERVO_AGENT_ID: agent, LERVO_CONVERSATION_ID: `wsp_${"d".repeat(24)}` }),
});

it("queues a served Stop as the session's own agent, whatever agent the server names", async () => {
  for (const server of [juno, null]) {
    const f = await fixture(false, "claude", true, true, 21);
    await launch(f.userState, orin);
    await appendFile(f.transcriptPath, skillLine("eli5"));
    await f.stop(f.transcriptPath, servedBy(f.userState, server));
    const { turns } = await listAgentMemoryTurns(f.root, now);
    expect(turns).toEqual([
      expect.objectContaining({
        agentId: orin,
        workspaceId: orinConversation,
        contextEventId: f.contextEventId,
        start: f.start,
        held: null,
      }),
    ]);
    expect(await readAgentMemoryUnattributed(f.root)).toBeNull();
  }
});

it("queues nothing for the owner's own terminal, even served by an agent's server", async () => {
  for (const agentless of [false, true]) {
    const f = await fixture(false, "claude", true, true, 21);
    // The owner's session has no launch record, or one naming no agent.
    if (agentless) await launch(f.userState);
    await f.stop(f.transcriptPath, servedBy(f.userState, juno));
    expect((await listAgentMemoryTurns(f.root, now)).turns).toEqual([]);
    expect(await readAgentMemoryUnattributed(f.root)).toBeNull();
  }
});

it("queues nothing and leaves attention when the launch records do not read", async () => {
  const f = await fixture(false, "claude", true, true, 21);
  const path = hostedLaunchRecordsPath({ LERVO_USER_STATE_DIRECTORY: f.userState });
  await writeFile(path, "{ not json");
  await f.stop(f.transcriptPath, servedBy(f.userState, juno));
  expect((await listAgentMemoryTurns(f.root, now)).turns).toEqual([]);
  const unattributed = await readAgentMemoryUnattributed(f.root);
  expect(unattributed).toEqual({
    reason: "launch_records_unreadable",
    firstAt: now.toISOString(),
    lastAt: now.toISOString(),
    captures: 1,
    deliveries: 0,
  });
  expect(agentMemoryUnattributedAttentionItems(unattributed, now)).toEqual([
    expect.objectContaining({
      kind: "agent_memory_unattributed",
      reason: "launch_records_unreadable",
      captures: 1,
      deliveries: 0,
      requiresUserAction: true,
    }),
  ]);
  // Another skipped turn adds to the count; a Stop that reads the records clears it.
  const stop = (environment: NodeJS.ProcessEnv) =>
    memorySessionAgent({
      root: f.root,
      provider: "claude",
      providerSessionId: "session",
      occasion: "capture",
      occurredAt: new Date(now.getTime() + 1000).toISOString(),
      environment,
    });
  expect(await stop(servedBy(f.userState, juno))).toBeNull();
  expect(await readAgentMemoryUnattributed(f.root)).toMatchObject({ captures: 2, deliveries: 0 });
  await writeFile(path, `{"schemaVersion":1,"records":[]}`);
  await launch(f.userState, orin);
  expect(await stop(servedBy(f.userState, juno))).toEqual({
    agentId: orin,
    conversationId: orinConversation,
  });
  expect(await readAgentMemoryUnattributed(f.root)).toBeNull();
});

it("queues nothing before the writer selects schema 21", async () => {
  const f = await fixture();
  await launch(f.userState, orin);
  await f.stop(f.transcriptPath, servedBy(f.userState, juno));
  expect((await listAgentMemoryTurns(f.root, now)).turns).toEqual([]);
});

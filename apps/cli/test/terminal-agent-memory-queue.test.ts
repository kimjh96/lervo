import { appendFile, writeFile } from "node:fs/promises";

import { sha256 } from "@lervo/repository-knowledge";
import { listAgentMemoryTurns } from "@lervo/repository-knowledge-runtime";
import { expect, it } from "vitest";

import { agentMemoryUnattributedAttentionItems } from "../src/agent-memory-unattributed-attention.js";
import { memorySessionAgent, readAgentMemoryUnattributed } from "../src/memory-session-agent.js";
import { hostedLaunchRecordsPath, recordHostedLaunch } from "../src/hosted-launch-records.js";
import { openTerminalTurn, sessionOpenTerminalTurn } from "../src/terminal-open-turns.js";
import { fixture, now, skillLine } from "./terminal-native-skill-fixture.js";

// ADR-0693: an agent's Stop queues its turn for memory capture as the agent its session's launch
// record names. A served Stop runs with the context server's environment, which may name whichever
// agent started the server, or none; the owner's terminal queues nothing.
const juno = `agt_${"a".repeat(24)}`;
const orin = `agt_${"c".repeat(24)}`;
const orinConversation = `wsp_${"b".repeat(24)}`;
/** The provider session digest of the fixture's session `session`. */
const digest = sha256("claude\0session");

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

it("queues the store sequence its own prompt's marker kept, and none from another prompt's (pli_0411f564)", async () => {
  for (const own of [true, false]) {
    const f = await fixture(false, "claude", true, true, 21);
    await launch(f.userState, orin);
    const marker = (await sessionOpenTerminalTurn(f.root, digest, now))!;
    await openTerminalTurn(f.root, {
      ...marker,
      ...(own ? {} : { contextEventId: `evt_${"9".repeat(24)}` }),
      knowledgeSeqAtPrompt: 41,
    });
    await f.stop();
    const { turns } = await listAgentMemoryTurns(f.root, now);
    expect(turns).toEqual([
      expect.objectContaining({
        contextEventId: f.contextEventId,
        knowledgeSeqAtPrompt: own ? 41 : null,
      }),
    ]);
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
    recoveredAt: null,
    captures: 1,
    deliveries: 0,
  });
  expect(agentMemoryUnattributedAttentionItems(unattributed, now)).toEqual([
    expect.objectContaining({
      kind: "agent_memory_unattributed",
      state: "action_required",
      reason: "launch_records_unreadable",
      captures: 1,
      deliveries: 0,
      requiresUserAction: true,
    }),
  ]);
});

it("keeps the record of turns it lost once the launch records read again, for a day after the last miss", async () => {
  const f = await fixture(false, "claude", true, true, 21);
  const path = hostedLaunchRecordsPath({ LERVO_USER_STATE_DIRECTORY: f.userState });
  const at = (minutes: number) => new Date(now.getTime() + minutes * 60_000);
  const stop = (minutes: number) =>
    memorySessionAgent({
      root: f.root,
      provider: "claude",
      providerSessionId: "session",
      occasion: "capture",
      occurredAt: at(minutes).toISOString(),
      environment: servedBy(f.userState, juno),
    });
  await writeFile(path, "{ not json");
  expect(await stop(0)).toBeNull();
  expect(await stop(1)).toBeNull();
  // The records read again: the session's agent is back, and the loss stays on record.
  await writeFile(path, `{"schemaVersion":1,"records":[]}`);
  await launch(f.userState, orin);
  expect(await stop(2)).toEqual({ agentId: orin, conversationId: orinConversation });
  const recovered = await readAgentMemoryUnattributed(f.root);
  expect(recovered).toMatchObject({
    firstAt: at(0).toISOString(),
    recoveredAt: at(2).toISOString(),
    captures: 2,
  });
  // A later readable Stop keeps the first recovery time.
  await stop(3);
  expect(await readAgentMemoryUnattributed(f.root)).toEqual(recovered);
  expect(agentMemoryUnattributedAttentionItems(recovered, at(3))).toEqual([
    expect.objectContaining({
      state: "informational",
      recoveredAt: at(2).toISOString(),
      captures: 2,
      requiresUserAction: false,
    }),
  ]);
  // The item stands until 24 hours after the last miss, at minute 1, as the gate's item does;
  // after that it is gone, and the next readable Stop removes the record.
  const day = 24 * 60;
  expect(agentMemoryUnattributedAttentionItems(recovered, at(day))).toHaveLength(1);
  expect(agentMemoryUnattributedAttentionItems(recovered, at(day + 2))).toEqual([]);
  await stop(day + 2);
  expect(await readAgentMemoryUnattributed(f.root)).toBeNull();
});

it("clears a miss no hook recovered from a day after it, as the gate's item does", async () => {
  const f = await fixture(false, "claude", true, true, 21);
  await writeFile(
    hostedLaunchRecordsPath({ LERVO_USER_STATE_DIRECTORY: f.userState }),
    "{ not json",
  );
  await f.stop(f.transcriptPath, servedBy(f.userState, juno));
  const open = await readAgentMemoryUnattributed(f.root);
  expect(agentMemoryUnattributedAttentionItems(open, now)).toHaveLength(1);
  expect(
    agentMemoryUnattributedAttentionItems(open, new Date(now.getTime() + 24 * 3_600_000 + 1)),
  ).toEqual([]);
});

it("adds a miss after recovery to the earlier loss", async () => {
  const f = await fixture(false, "claude", true, true, 21);
  const path = hostedLaunchRecordsPath({ LERVO_USER_STATE_DIRECTORY: f.userState });
  const stop = (minutes: number) =>
    memorySessionAgent({
      root: f.root,
      provider: "claude",
      providerSessionId: "session",
      occasion: "capture",
      occurredAt: new Date(now.getTime() + minutes * 60_000).toISOString(),
      environment: servedBy(f.userState, juno),
    });
  await writeFile(path, "{ not json");
  await stop(0);
  await writeFile(path, `{"schemaVersion":1,"records":[]}`);
  await stop(1);
  await writeFile(path, "{ not json");
  await stop(2);
  expect(await readAgentMemoryUnattributed(f.root)).toMatchObject({
    firstAt: now.toISOString(),
    recoveredAt: null,
    captures: 2,
  });
});

it("queues nothing before the writer selects schema 21", async () => {
  const f = await fixture();
  await launch(f.userState, orin);
  await f.stop(f.transcriptPath, servedBy(f.userState, juno));
  expect((await listAgentMemoryTurns(f.root, now)).turns).toEqual([]);
});

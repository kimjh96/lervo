import { appendFile } from "node:fs/promises";

import { listAgentMemoryTurns } from "@lervo/repository-knowledge-runtime";
import { expect, it } from "vitest";

import { fixture, now, skillLine } from "./terminal-native-skill-fixture.js";

// ADR-0693: an agent's Stop queues its turn for memory capture; the owner's terminal does not.
const agent = { agentId: `agt_${"a".repeat(24)}`, conversationId: `wsp_${"b".repeat(24)}` };

it("queues an agent's turn with its transcript range once the writer records memory", async () => {
  const f = await fixture(false, "claude", true, true, 21);
  await appendFile(f.transcriptPath, skillLine("eli5"));
  await f.stop(f.transcriptPath, agent);
  const { turns } = await listAgentMemoryTurns(f.root, now);
  expect(turns).toEqual([
    expect.objectContaining({
      agentId: agent.agentId,
      workspaceId: agent.conversationId,
      contextEventId: f.contextEventId,
      start: f.start,
      held: null,
    }),
  ]);
});

it("queues nothing for the owner's own terminal", async () => {
  const f = await fixture(false, "claude", true, true, 21);
  await f.stop(f.transcriptPath, null);
  expect((await listAgentMemoryTurns(f.root, now)).turns).toEqual([]);
});

it("queues nothing before the writer selects schema 21", async () => {
  const f = await fixture();
  await f.stop(f.transcriptPath, agent);
  expect((await listAgentMemoryTurns(f.root, now)).turns).toEqual([]);
});

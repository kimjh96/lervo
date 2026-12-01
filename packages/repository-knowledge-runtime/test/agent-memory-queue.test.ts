import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { sha256 } from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it } from "vitest";

import {
  AGENT_MEMORY_QUEUE,
  enqueueAgentMemoryTurn,
  holdAgentMemoryTurn,
  listAgentMemoryTurns,
  removeAgentMemoryTurn,
} from "../src/agent-memory-queue.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const now = new Date("2026-12-01T12:00:00.000Z");
function turn(index: number) {
  return {
    agentId: `agt_${"a".repeat(24)}`,
    workspaceId: `wsp_${"b".repeat(24)}`,
    provider: "claude" as const,
    providerSessionDigest: sha256("session"),
    contextEventId: `evt_${index.toString().padStart(24, "0")}`,
    start: null,
    end: null,
    startedAt: "2026-12-01T11:50:00.000Z",
    enqueuedAt: new Date(now.getTime() - (100 - index) * 1000).toISOString(),
    revisionBefore: null,
    revisionAfter: null,
  };
}

describe("the agent memory capture queue (ADR-0693)", () => {
  it("keeps private records oldest first, bounded, and expires them after a day", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-memory-queue-"));
    roots.push(root);
    for (let index = 0; index < 66; index++)
      expect(await enqueueAgentMemoryTurn(root, turn(index))).toBe(true);
    const file = resolve(root, AGENT_MEMORY_QUEUE, `${turn(0).contextEventId}.json`);
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    const listed = await listAgentMemoryTurns(root, now);
    expect(listed.turns).toHaveLength(64);
    expect(listed.expired).toBe(2);
    expect(listed.turns[0]?.contextEventId).toBe(turn(2).contextEventId);
    const later = new Date(now.getTime() + 24 * 3_600_000);
    expect(await listAgentMemoryTurns(root, later)).toEqual({ turns: [], expired: 64 });
  });

  it("refuses a malformed turn, and keeps a held turn with its reason and attempts", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-memory-queue-"));
    roots.push(root);
    expect(await enqueueAgentMemoryTurn(root, { ...turn(1), agentId: "agent" })).toBe(false);
    expect(await enqueueAgentMemoryTurn(root, { ...turn(1), workspaceId: "wks_1" })).toBe(false);
    await enqueueAgentMemoryTurn(root, turn(1));
    const [queued] = (await listAgentMemoryTurns(root, now)).turns;
    await holdAgentMemoryTurn(root, queued!, "cross_check_unsettled", now);
    const [held] = (await listAgentMemoryTurns(root, now)).turns;
    expect(held?.held).toEqual({
      reason: "cross_check_unsettled",
      attempts: 1,
      at: now.toISOString(),
    });
    await holdAgentMemoryTurn(root, held!, "provider_deferred", now);
    expect((await listAgentMemoryTurns(root, now)).turns[0]?.held).toMatchObject({
      reason: "provider_deferred",
      attempts: 1,
    });
    await removeAgentMemoryTurn(root, queued!.contextEventId);
    expect((await listAgentMemoryTurns(root, now)).turns).toEqual([]);
  });
});

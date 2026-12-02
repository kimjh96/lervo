import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { sha256 } from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it } from "vitest";

import {
  AGENT_MEMORY_QUEUE,
  AGENT_MEMORY_UNREADABLE,
  enqueueAgentMemoryTurn,
  holdAgentMemoryTurn,
  keepAgentMemoryProposals,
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
  it("keeps every private record oldest first, however many wait and however long", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-memory-queue-"));
    roots.push(root);
    const dayOld = { ...turn(0), enqueuedAt: "2026-11-30T11:00:00.000Z" };
    expect(await enqueueAgentMemoryTurn(root, dayOld)).toBe(true);
    for (let index = 1; index < 66; index++)
      expect(await enqueueAgentMemoryTurn(root, turn(index))).toBe(true);
    const file = resolve(root, AGENT_MEMORY_QUEUE, `${turn(0).contextEventId}.json`);
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    const listed = await listAgentMemoryTurns(root);
    expect(listed.turns).toHaveLength(66);
    expect(listed.setAside).toBe(0);
    expect(listed.turns[0]?.contextEventId).toBe(turn(0).contextEventId);
    expect(await listAgentMemoryTurns(root)).toEqual(listed);
  }, 30_000);

  it("moves a record that does not read aside instead of deleting it", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-memory-queue-"));
    roots.push(root);
    await enqueueAgentMemoryTurn(root, turn(1));
    const damaged = `${turn(2).contextEventId}.json`;
    await writeFile(resolve(root, AGENT_MEMORY_QUEUE, damaged), "{ not json");
    const listed = await listAgentMemoryTurns(root);
    expect(listed.turns.map((queued) => queued.contextEventId)).toEqual([turn(1).contextEventId]);
    expect(listed.setAside).toBe(1);
    expect(await readFile(resolve(root, AGENT_MEMORY_UNREADABLE, damaged), "utf8")).toBe(
      "{ not json",
    );
    expect((await listAgentMemoryTurns(root)).setAside).toBe(0);
  });

  it("keeps a turn's proposals until they are checked, and proposes again when they do not read", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-memory-queue-"));
    roots.push(root);
    await enqueueAgentMemoryTurn(root, turn(1));
    const [queued] = (await listAgentMemoryTurns(root)).turns;
    const proposal = {
      kind: "decision" as const,
      subject: "parser/style",
      text: "Parsers return numbers.",
      evidence: [],
      anchors: [],
      closesOn: [],
      waitsOn: "",
    };
    const kept = await keepAgentMemoryProposals(root, queued!, [proposal]);
    await holdAgentMemoryTurn(root, kept, "provider_deferred", now);
    expect((await listAgentMemoryTurns(root)).turns[0]).toMatchObject({
      proposed: [proposal],
      held: { reason: "provider_deferred", attempts: 0 },
    });
    await keepAgentMemoryProposals(root, queued!, [{ ...proposal, subject: "Upper" }]);
    expect((await listAgentMemoryTurns(root)).turns[0]).not.toHaveProperty("proposed");
  });

  it("refuses a malformed turn, and keeps a held turn with its reason and attempts", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-memory-queue-"));
    roots.push(root);
    expect(await enqueueAgentMemoryTurn(root, { ...turn(1), agentId: "agent" })).toBe(false);
    expect(await enqueueAgentMemoryTurn(root, { ...turn(1), workspaceId: "wks_1" })).toBe(false);
    await enqueueAgentMemoryTurn(root, turn(1));
    const [queued] = (await listAgentMemoryTurns(root)).turns;
    await holdAgentMemoryTurn(root, queued!, "cross_check_unsettled", now);
    const [held] = (await listAgentMemoryTurns(root)).turns;
    expect(held?.held).toEqual({
      reason: "cross_check_unsettled",
      attempts: 1,
      at: now.toISOString(),
    });
    await holdAgentMemoryTurn(root, held!, "provider_deferred", now);
    expect((await listAgentMemoryTurns(root)).turns[0]?.held).toMatchObject({
      reason: "provider_deferred",
      attempts: 1,
    });
    await removeAgentMemoryTurn(root, queued!.contextEventId);
    expect((await listAgentMemoryTurns(root)).turns).toEqual([]);
  });
});

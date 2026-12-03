import { mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { sha256 } from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it } from "vitest";

import { readAgentMemoryBacklog } from "../src/agent-memory-backlog.js";
import {
  AGENT_MEMORY_ABANDONED,
  AGENT_MEMORY_QUEUE,
  abandonAgentMemoryTurn,
  enqueueAgentMemoryTurn,
  listAgentMemoryTurns,
} from "../src/agent-memory-queue.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

function turn(index: number, enqueuedAt: string) {
  return {
    agentId: `agt_${"a".repeat(24)}`,
    workspaceId: null,
    provider: "claude" as const,
    providerSessionDigest: sha256("session"),
    contextEventId: `evt_${index.toString().padStart(24, "0")}`,
    start: null,
    end: null,
    startedAt: enqueuedAt,
    enqueuedAt,
    revisionBefore: null,
    revisionAfter: null,
  };
}

describe("the agent memory capture backlog (ADR-0693)", () => {
  it("reads the queue's size and oldest turn without changing the queue", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-memory-backlog-"));
    roots.push(root);
    expect(await readAgentMemoryBacklog(root, new Date(0))).toEqual({
      queued: 0,
      oldestEnqueuedAt: null,
      unreadable: 0,
      abandoned: 0,
      newestSetAsideAt: null,
    });
    await enqueueAgentMemoryTurn(root, turn(1, "2026-12-01T10:00:00.000Z"));
    await enqueueAgentMemoryTurn(root, turn(2, "2026-11-30T09:00:00.000Z"));
    await writeFile(resolve(root, AGENT_MEMORY_QUEUE, "evt_damaged_record.json"), "{ not json");
    const backlog = await readAgentMemoryBacklog(root, new Date(0));
    expect(backlog).toMatchObject({ queued: 3, oldestEnqueuedAt: "2026-11-30T09:00:00.000Z" });
    // Reading moved nothing: the damaged record is still queued for the next cycle to set aside.
    expect((await readdir(resolve(root, AGENT_MEMORY_QUEUE))).sort()).toHaveLength(3);
  });

  it("counts records set aside since the given time, by when they were moved", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-memory-backlog-"));
    roots.push(root);
    const before = new Date(Date.now() - 1000);
    await enqueueAgentMemoryTurn(root, turn(1, "2026-11-01T10:00:00.000Z"));
    await writeFile(resolve(root, AGENT_MEMORY_QUEUE, "evt_damaged_record.json"), "{ not json");
    // An old record keeps an old time in the queue; setting it aside stamps the move.
    const old = new Date("2026-11-01T10:00:00.000Z");
    await utimes(resolve(root, AGENT_MEMORY_QUEUE, `${turn(1, "").contextEventId}.json`), old, old);
    expect((await listAgentMemoryTurns(root)).setAside).toBe(1);
    await abandonAgentMemoryTurn(root, turn(1, "").contextEventId);
    const backlog = await readAgentMemoryBacklog(root, before);
    expect(backlog).toMatchObject({
      queued: 0,
      oldestEnqueuedAt: null,
      unreadable: 1,
      abandoned: 1,
    });
    expect(Date.parse(backlog.newestSetAsideAt!)).toBeGreaterThanOrEqual(before.getTime());

    // A record set aside before the window is kept but no longer counted.
    const stale = resolve(root, AGENT_MEMORY_ABANDONED, "evt_set_aside_long_ago.json");
    await writeFile(stale, "{}");
    await utimes(stale, old, old);
    expect(await readAgentMemoryBacklog(root, before)).toMatchObject({ abandoned: 1 });
  });
});

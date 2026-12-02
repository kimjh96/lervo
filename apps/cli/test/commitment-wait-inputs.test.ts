import type { KnowledgeStoreStorage, ProjectStorage } from "@lervo/project-storage";
import type { AgentMemoryEntry } from "@lervo/repository-knowledge";
import { describe, expect, it } from "vitest";

import { answersDelivered, sessionWaitChecks } from "../src/commitment-wait-inputs.js";

const juno = `agt_${"a".repeat(24)}`;
const itemId = `memory_${"1".repeat(24)}`;
const commitment = (waiting: boolean): AgentMemoryEntry => ({
  schemaVersion: 1,
  agentId: juno,
  workspaceId: null,
  subject: "review/908",
  kind: "commitment",
  text: "Land the review.",
  scope: { paths: [], actions: [] },
  source: { origin: "agent_record", sessionDigest: null, workDigest: null, evidence: [] },
  anchors: [],
  closesOn: [],
  waitsOn: waiting
    ? {
        event: "room_answered",
        anchor: null,
        fromAgentId: `agt_${"b".repeat(24)}`,
        conversationId: null,
        since: "2026-12-01T10:00:00.000Z",
      }
    : null,
  level: "agent",
  recordedAt: "2026-12-01T10:00:00.000Z",
});

function checks(entry: AgentMemoryEntry, unreadable: string[]) {
  return sessionWaitChecks({
    storage: {} as KnowledgeStoreStorage,
    evidenceRoot: "/repo",
    openProject: () => Promise.reject(new Error("the project is not opened")),
    entries: [{ entry }],
    readMemory: async () => ({
      entries: [{ itemId, contentHash: `sha256:${"0".repeat(64)}`, entry, version: 1 }],
      unreadable,
    }),
  });
}

describe("session start's wait labels", () => {
  it("names every wait store_unreadable when a memory item does not read", async () => {
    // The item that does not read could be a giver's hand-off, which the holder chain needs.
    const check = await checks(commitment(true), [`memory_${"2".repeat(24)}`]);
    expect(check?.({ itemId, entry: commitment(true) })).toEqual({ unchecked: "store_unreadable" });
  });

  it("reads nothing for an agent whose entries wait on nothing", async () => {
    expect(await checks(commitment(false), [`memory_${"2".repeat(24)}`])).toBeUndefined();
  });
});

describe("the teammates' messages that reached an agent", () => {
  it("joins who sent a message to when it was delivered, and leaves out one never delivered", () => {
    const orin = `agt_${"b".repeat(24)}`;
    const records = [
      ["room.mention.recorded", { mentionId: "m1", fromAgentId: orin, toAgentId: juno }],
      ["room.mention.recorded", { mentionId: "m2", fromAgentId: orin, toAgentId: juno }],
      // The owner's own mention names no agent.
      ["room.mention.recorded", { mentionId: "m3", fromAgentId: null, toAgentId: juno }],
      ["room.mention.delivered", { mentionId: "m1", occurredAt: "2026-12-01T10:05:00.000Z" }],
      ["room.mention.delivered", { mentionId: "m3", occurredAt: "2026-12-01T10:06:00.000Z" }],
    ] as const;
    const events = {
      list: ({ types }: { types: string[] }) =>
        records.filter(([type]) => types.includes(type)).map(([, payload]) => ({ payload })),
    };
    expect(answersDelivered({ events } as unknown as Pick<ProjectStorage, "events">)).toEqual([
      { fromAgentId: orin, toAgentId: juno, deliveredAt: "2026-12-01T10:05:00.000Z" },
    ]);
  });
});

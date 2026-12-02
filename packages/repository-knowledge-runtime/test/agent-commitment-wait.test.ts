import {
  agentMemoryItemId,
  type AgentMemoryEntry,
  type AgentMemoryWait,
} from "@lervo/repository-knowledge";
import { describe, expect, it } from "vitest";

import { commitmentWaitOutcome, type CommitmentWaitInput } from "../src/agent-commitment-wait.js";
import { AgentMemoryError, type StoredAgentMemory } from "../src/agent-memory-store.js";
import { resolveAgentMemoryWait } from "../src/agent-memory-refs.js";

const juno = `agt_${"a".repeat(24)}`;
const orin = `agt_${"b".repeat(24)}`;
const haru = `agt_${"c".repeat(24)}`;
const subject = "review/908";
const since = "2026-12-01T10:00:00.000Z";
const at = (minutes: number) => new Date(Date.parse(since) + minutes * 60_000).toISOString();
const pr = { kind: "pull_request", repository: "o/r", number: 908 } as const;
const answer: AgentMemoryWait = {
  event: "room_answered",
  anchor: null,
  fromAgentId: orin,
  conversationId: null,
  since,
};
const RETIRED = [
  "ci_completed",
  "review_commented",
  "pr_merged",
  "pr_closed",
  "tag_published",
] as const;
const retired = (event: (typeof RETIRED)[number]): AgentMemoryWait => ({
  event,
  anchor: event === "tag_published" ? { kind: "tag", name: "v1.0.0" } : pr,
  fromAgentId: null,
  conversationId: null,
  since,
});

function held(agentId: string, wait: AgentMemoryWait): StoredAgentMemory {
  const entry: AgentMemoryEntry = {
    schemaVersion: 1,
    agentId,
    workspaceId: null,
    subject,
    kind: "commitment",
    text: "Land the review.",
    scope: { paths: [], actions: [] },
    source: { origin: "agent_record", sessionDigest: null, workDigest: null, evidence: [] },
    anchors: [pr],
    closesOn: [pr],
    waitsOn: wait,
    level: "agent",
    recordedAt: since,
  };
  const itemId = agentMemoryItemId(agentId, subject);
  return { itemId, contentHash: `sha256:${"0".repeat(64)}`, version: 1, entry };
}

const outcome = (wait: AgentMemoryWait, overrides: Partial<CommitmentWaitInput> = {}) =>
  commitmentWaitOutcome({
    itemId: agentMemoryItemId(juno, subject),
    agentId: juno,
    subject,
    wait,
    answers: [],
    all: [held(juno, wait)],
    ...overrides,
  });

describe("whether a commitment's wait ended (ADR-0696, ADR-0699)", () => {
  it("ends room_answered once the awaited agent's message reached the holder after since", () => {
    const sent = (fromAgentId: string, toAgentId: string, deliveredAt: string) => [
      { fromAgentId, toAgentId, deliveredAt },
    ];
    expect(outcome(answer, { answers: sent(orin, juno, at(5)) })).toEqual({ outcome: "ended" });
    // Another agent's message, the awaited agent's to another, or one before the wait ends nothing.
    expect(outcome(answer, { answers: sent(haru, juno, at(5)) })).toEqual({ outcome: "waiting" });
    expect(outcome(answer, { answers: sent(orin, haru, at(5)) })).toEqual({ outcome: "waiting" });
    expect(outcome(answer, { answers: sent(orin, juno, at(-5)) })).toEqual({ outcome: "waiting" });
    expect(outcome(answer, { answers: sent(orin, juno, since) })).toEqual({ outcome: "waiting" });
  });

  it.each(RETIRED)("keeps no one waiting on %s, which Lervo no longer watches", (event) => {
    expect(outcome(retired(event))).toEqual({ outcome: "ended" });
  });

  it("calls a wait two agents hold after an unfinished hand-off unchecked", () => {
    const all = [held(juno, answer), held(haru, answer)];
    expect(outcome(answer, { all })).toEqual({
      outcome: "unchecked",
      reason: "handoff_incomplete",
    });
    // The same subject with a different wait is two agents' separate work.
    const separate = [held(juno, answer), held(haru, { ...answer, since: at(1) })];
    expect(outcome(answer, { all: separate })).toEqual({ outcome: "waiting" });
  });
});

describe("taking a wait", () => {
  const take = (text: string) => resolveAgentMemoryWait(text, { since, conversationId: null });

  it("takes a teammate's answer", () => {
    expect(take(`room_answered:${orin}`)).toEqual(answer);
  });

  it.each(RETIRED)("refuses %s by name, and points to a teammate's answer", (event) => {
    const refused = () => take(`${event}:pr:908`);
    expect(refused).toThrow(AgentMemoryError);
    expect(refused).toThrow(expect.objectContaining({ code: "agent_memory_wait_retired" }));
    expect(refused).toThrow(/room_answered/u);
  });

  it("refuses anything else as no wait", () => {
    expect(() => take("lunch")).toThrow(expect.objectContaining({ code: "agent_memory_invalid" }));
  });
});

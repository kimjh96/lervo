import { describe, expect, it } from "vitest";

import {
  agentMemoryEntryProblem,
  parseAgentMemoryCaptureResponse,
  selectAgentMemoryAtStart,
  type AgentMemoryEntry,
  type AgentMemoryWait,
} from "../src/index.js";

const agentId = `agt_${"a".repeat(24)}`;
const orin = `agt_${"b".repeat(24)}`;
const since = "2026-12-01T10:00:00.000Z";
const pr = { kind: "pull_request" as const, repository: "o/r", number: 888 };

function commitment(waitsOn: AgentMemoryWait | null, subject = "review/888"): AgentMemoryEntry {
  return {
    schemaVersion: 1,
    agentId,
    workspaceId: null,
    subject,
    kind: "commitment",
    text: "Merge the schema pull request once CI passes.",
    scope: { paths: [], actions: [] },
    source: { origin: "agent_record", sessionDigest: null, workDigest: null, evidence: [] },
    anchors: [pr],
    closesOn: [pr],
    waitsOn,
    level: "agent",
    recordedAt: since,
  };
}

const ci: AgentMemoryWait = {
  event: "ci_completed",
  anchor: pr,
  fromAgentId: null,
  conversationId: null,
  since,
};
const answer: AgentMemoryWait = {
  event: "room_answered",
  anchor: null,
  fromAgentId: orin,
  conversationId: `wsp_${"c".repeat(24)}`,
  since,
};

describe("what a commitment waits on (ADR-0693, ADR-0696)", () => {
  it("reads a stored wait on an answer, or on an event no longer watched, on a commitment only", () => {
    expect(agentMemoryEntryProblem(commitment(ci))).toBeNull();
    expect(agentMemoryEntryProblem(commitment(answer))).toBeNull();
    expect(
      agentMemoryEntryProblem(
        commitment({ ...ci, event: "tag_published", anchor: { kind: "tag", name: "v0.78.0" } }),
      ),
    ).toBeNull();
    expect(agentMemoryEntryProblem({ ...commitment(ci), kind: "decision", closesOn: [] })).toMatch(
      /Only a commitment/u,
    );
    expect(agentMemoryEntryProblem(commitment({ ...ci, anchor: null }))).toMatch(/pull request/u);
    expect(agentMemoryEntryProblem(commitment({ ...answer, fromAgentId: null }))).toMatch(
      /names the agent/u,
    );
    expect(
      agentMemoryEntryProblem(commitment({ ...ci, event: "deploy_done" as never })),
    ).not.toBeNull();
  });

  it("starts a session with commitments that wait on nothing first, naming each wait", () => {
    const entries = [
      { entry: commitment(ci, "a/retired"), version: 3 },
      { entry: commitment(null, "a/free"), version: 1 },
      { entry: commitment(answer, "a/waiting"), version: 2 },
    ].map(({ entry, version }) => ({
      itemId: `memory_${version.toString().padStart(24, "0")}`,
      contentHash: `sha256:${version.toString().padStart(64, "0")}`,
      version,
      entry,
    }));
    const { text } = selectAgentMemoryAtStart({
      entries,
      states: new Map(),
      conversationId: null,
      characterLimit: 2000,
    });
    expect(text.split("\n").slice(1)).toEqual([
      "- commitment a/free",
      "- commitment a/retired (waited on ci_completed PR #888, no longer watched)",
      `- commitment a/waiting (waiting on room_answered ${orin})`,
    ]);
  });

  it("captures a commitment's wait, and refuses a wait on anything else", () => {
    const proposal = {
      kind: "commitment",
      subject: "review/888",
      text: "Merge once Orin approves.",
      evidence: [],
      anchors: ["pr:888"],
      closesOn: ["tag:v0.78.0"],
      waitsOn: `room_answered:${orin}`,
    };
    expect(
      parseAgentMemoryCaptureResponse({ schemaVersion: 1, entries: [proposal] })[0]?.waitsOn,
    ).toBe(`room_answered:${orin}`);
    for (const invalid of [
      { ...proposal, waitsOn: "ci_completed:pr:888" },
      { ...proposal, waitsOn: "pr_merged:pr:888" },
      { ...proposal, waitsOn: "tag_published:tag:v1" },
      { ...proposal, waitsOn: "lunch" },
      { ...proposal, kind: "decision", waitsOn: `room_answered:${orin}` },
    ])
      expect(() =>
        parseAgentMemoryCaptureResponse({ schemaVersion: 1, entries: [invalid] }),
      ).toThrow(TypeError);
  });
});

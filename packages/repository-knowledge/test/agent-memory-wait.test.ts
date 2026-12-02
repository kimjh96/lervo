import { describe, expect, it } from "vitest";

import {
  agentMemoryCommitmentState,
  agentMemoryEntryProblem,
  parseAgentMemoryCaptureResponse,
  selectAgentMemoryAtStart,
  type AgentMemoryEntry,
  type AgentMemoryWait,
  type AgentMemoryWaitCheck,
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

  it("is actionable when it waits on nothing or its event happened, and waits when unchecked", () => {
    const happened = { happened: true };
    expect(agentMemoryCommitmentState(commitment(null), () => ({ happened: false }))).toBe(
      "actionable",
    );
    const state = (wait: AgentMemoryWait, check: AgentMemoryWaitCheck) =>
      agentMemoryCommitmentState(commitment(wait), () => check);
    expect(state(answer, happened)).toBe("actionable");
    expect(state(answer, { happened: false })).toBe("waiting");
    expect(state(answer, { unchecked: "store_unreadable" })).toBe("waiting");
    // An event Lervo no longer watches keeps no one waiting, whatever a check would say.
    expect(state(ci, { happened: false })).toBe("actionable");
    expect(state(ci, { unchecked: "gh failed" })).toBe("actionable");
    expect(
      agentMemoryCommitmentState(
        { ...commitment(null), kind: "result", closesOn: [] },
        () => happened,
      ),
    ).toBe("not_commitment");
  });

  it("starts a session with actionable commitments before waiting ones, naming the wait", () => {
    const entries = [
      { entry: commitment(ci, "a/waiting"), version: 3 },
      { entry: commitment(null, "a/actionable"), version: 1 },
      { entry: commitment(answer, "a/answered"), version: 2 },
    ].map(({ entry, version }) => ({
      itemId: `memory_${version.toString().padStart(24, "0")}`,
      contentHash: `sha256:${version.toString().padStart(64, "0")}`,
      version,
      entry,
    }));
    const start = (check?: (wait: AgentMemoryWait) => AgentMemoryWaitCheck) =>
      selectAgentMemoryAtStart({
        entries,
        states: new Map(),
        conversationId: null,
        characterLimit: 2000,
        ...(check === undefined ? {} : { checkWait: ({ entry }) => check(entry.waitsOn!) }),
      })
        .text.split("\n")
        .slice(1);
    const retired = "- commitment a/waiting (waited on ci_completed PR #888, no longer watched)";
    expect(start(() => ({ happened: true }))).toEqual([
      retired,
      `- commitment a/answered (room_answered ${orin} happened)`,
      "- commitment a/actionable",
    ]);
    // A wait no check could settle is named unchecked, with why, never as a plain wait.
    expect(start(() => ({ unchecked: "store_unreadable" }))).toEqual([
      retired,
      "- commitment a/actionable",
      `- commitment a/answered (waiting on room_answered ${orin}, unchecked: store_unreadable)`,
    ]);
    expect(start()[2]).toBe(
      `- commitment a/answered (waiting on room_answered ${orin}, unchecked: no event check yet)`,
    );
    // The check gets only the items that still wait.
    const asked: string[] = [];
    selectAgentMemoryAtStart({
      entries,
      states: new Map(),
      conversationId: null,
      characterLimit: 2000,
      checkWait: ({ itemId }) => (asked.push(itemId), { happened: false }),
    });
    expect(asked).toEqual([entries[2]!.itemId]);
  });

  it("captures a commitment's wait, and refuses a wait on anything else", () => {
    const proposal = {
      kind: "commitment",
      subject: "review/888",
      text: "Merge once Orin approves.",
      evidence: [],
      anchors: ["pr:888"],
      closesOn: ["pr:888"],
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

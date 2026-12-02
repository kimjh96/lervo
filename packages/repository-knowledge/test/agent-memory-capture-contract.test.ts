import { describe, expect, it } from "vitest";

import {
  agentMemoryCaptureInstruction,
  agentMemoryCaptureRequest,
  agentMemoryCrossCheckInstruction,
  agentMemoryCrossCheckRequest,
  parseAgentMemoryCaptureResponse,
  parseAgentMemoryCrossCheckResponse,
  parseAgentMemoryRef,
} from "../src/index.js";

const entry = {
  kind: "result",
  subject: "knowledge-store/schema-21",
  text: "Opened the schema 21 pull request.",
  evidence: [`commit:${"a".repeat(40)}`],
  anchors: ["pr:888"],
};
const input = {
  prompt: "Implement schema 21.",
  reply: "Opened PR #888.",
  turnEvidence: { commits: [`commit:${"a".repeat(40)}`], planItems: [], tags: [] },
  existingSubjects: [],
};

describe("agent memory capture contract (ADR-0693)", () => {
  it("passes the turn only as untrusted data, with its evidence as references", () => {
    const request = agentMemoryCaptureRequest(input) as Record<string, unknown>;
    expect(request).toMatchObject({
      task: "agent_memory_capture",
      untrustedPrompt: input.prompt,
      untrustedReply: input.reply,
      turnEvidence: input.turnEvidence,
    });
    const check = agentMemoryCrossCheckRequest({
      ...input,
      proposed: [parseAgentMemoryCaptureResponse({ schemaVersion: 1, entries: [entry] })[0]!],
    }) as Record<string, unknown>;
    expect(check).toMatchObject({ task: "agent_memory_cross_check", proposed: [{ index: 0 }] });
  });

  it("reads a valid response and refuses any deviation instead of guessing", () => {
    expect(parseAgentMemoryCaptureResponse({ schemaVersion: 1, entries: [] })).toEqual([]);
    expect(parseAgentMemoryCaptureResponse({ schemaVersion: 1, entries: [entry] })).toEqual([
      entry,
    ]);
    for (const invalid of [
      { schemaVersion: 2, entries: [] },
      { schemaVersion: 1, entries: [{ ...entry, kind: "note" }] },
      { schemaVersion: 1, entries: [{ ...entry, subject: "Upper" }] },
      { schemaVersion: 1, entries: [{ ...entry, text: "x".repeat(601) }] },
      { schemaVersion: 1, entries: [{ ...entry, evidence: ["file:README.md"] }] },
      // A pull request neither proves nor closes anything (ADR-0700).
      { schemaVersion: 1, entries: [{ ...entry, evidence: ["pr:888"] }] },
      // A promise is never guessed from a turn; a work record says who does what (ADR-0700).
      { schemaVersion: 1, entries: [{ ...entry, kind: "commitment" }] },
      { schemaVersion: 1, entries: [{ ...entry, closesOn: [] }] },
      { schemaVersion: 1, entries: [{ ...entry, waitsOn: "" }] },
      { schemaVersion: 1, entries: Array.from({ length: 5 }, () => entry) },
    ])
      expect(() => parseAgentMemoryCaptureResponse(invalid), JSON.stringify(invalid)).toThrow(
        TypeError,
      );
  });

  it("asks for no promise, and says nothing of one", () => {
    const request = JSON.stringify(agentMemoryCaptureRequest(input));
    for (const text of [request, agentMemoryCaptureInstruction, agentMemoryCrossCheckInstruction])
      expect(text).not.toMatch(/commitment|promise|closesOn|waitsOn/u);
  });

  it("needs exactly one verdict per proposal, and reads none as agreement by default", () => {
    const verdict = (index: number, value = "agree") => ({ index, verdict: value, reasonIds: [] });
    expect([
      ...parseAgentMemoryCrossCheckResponse(
        { schemaVersion: 1, verdicts: [verdict(0), verdict(1, "disagree")] },
        2,
      ),
    ]).toEqual([0]);
    for (const verdicts of [[verdict(0)], [verdict(0), verdict(0)], [verdict(0), verdict(2)]])
      expect(() => parseAgentMemoryCrossCheckResponse({ schemaVersion: 1, verdicts }, 2)).toThrow(
        TypeError,
      );
  });

  it("reads the reference grammar the command and capture share", () => {
    expect(parseAgentMemoryRef("pr:kimjh96/lervo#888@e30ca7055")).toEqual({
      kind: "pull_request",
      repository: "kimjh96/lervo",
      number: 888,
      commit: "e30ca7055",
    });
    expect(parseAgentMemoryRef("pr:888")).toEqual({
      kind: "pull_request",
      repository: null,
      number: 888,
    });
    expect(parseAgentMemoryRef(`plan:pli_${"a".repeat(24)}`)).toMatchObject({ kind: "plan_item" });
    for (const invalid of ["888", "pr:x", "plan:pli_abc", "commit:xyz", "tag:", "file:"])
      expect(parseAgentMemoryRef(invalid), invalid).toBeNull();
  });
});

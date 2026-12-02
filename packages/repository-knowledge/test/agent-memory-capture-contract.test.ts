import { describe, expect, it } from "vitest";

import {
  agentMemoryCaptureRequest,
  agentMemoryCrossCheckRequest,
  parseAgentMemoryCaptureResponse,
  parseAgentMemoryCrossCheckResponse,
  parseAgentMemoryRef,
} from "../src/index.js";

const entry = {
  kind: "result" as const,
  subject: "knowledge-store/schema-21",
  text: "Opened the schema 21 pull request.",
  evidence: ["pr:888"],
  anchors: ["pr:888"],
  closesOn: [],
  waitsOn: "",
};
const noEvidence = { commits: [], pullRequests: [], planItems: [], tags: [] };
const turns = [
  {
    prompt: "Implement schema 21.",
    reply: "Opened PR #888.",
    turnEvidence: { ...noEvidence, pullRequests: ["pr:kimjh96/lervo#888"] },
  },
  { prompt: "Thanks.", reply: "Done.", turnEvidence: noEvidence },
];

describe("agent memory capture contract (ADR-0693)", () => {
  it("passes each turn only as untrusted data, with its own evidence as references", () => {
    const request = agentMemoryCaptureRequest({ turns, existingSubjects: [] });
    expect(request).toMatchObject({
      task: "agent_memory_capture",
      turns: turns.map((input, turn) => ({
        turn,
        untrustedPrompt: input.prompt,
        untrustedReply: input.reply,
        turnEvidence: input.turnEvidence,
      })),
    });
    const check = agentMemoryCrossCheckRequest({ turns, proposed: [[entry], [entry, entry]] });
    expect(check).toMatchObject({
      task: "agent_memory_cross_check",
      proposed: [
        { index: 0, turn: 0 },
        { index: 1, turn: 1 },
        { index: 2, turn: 1 },
      ],
    });
  });

  it("reads each turn's entries and refuses any deviation instead of guessing", () => {
    const of = (turn: unknown, change: object = {}) => ({ turn, ...entry, ...change });
    const read = (entries: unknown[], schemaVersion = 1) =>
      parseAgentMemoryCaptureResponse({ schemaVersion, entries }, 2);
    expect(read([])).toEqual([[], []]);
    expect(read([of(1)])).toEqual([[], [entry]]);
    expect(read([of(1), of(0), of(1)])).toEqual([[entry], [entry, entry]]);
    expect(() => read([], 2)).toThrow(TypeError);
    for (const invalid of [
      [of(0, { kind: "note" })],
      [of(0, { subject: "Upper" })],
      [of(0, { text: "x".repeat(601) })],
      [of(0, { evidence: ["file:README.md"] })],
      // Only a turn of this batch, at most four times; a turn is never guessed.
      Array.from({ length: 5 }, () => of(0)),
      [entry],
      [of(2)],
      [of(-1)],
      [of(0.5)],
      [of("0")],
    ])
      expect(() => read(invalid), JSON.stringify(invalid)).toThrow(TypeError);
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

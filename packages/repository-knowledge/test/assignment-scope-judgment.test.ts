import {
  assertProviderOutputSchemaForSource,
  assertProviderPromptAsksNoHashCopy,
} from "@lervo/schemas";
import { describe, expect, it } from "vitest";

import {
  assignmentScopeCheckInstruction,
  assignmentScopeCheckRequest,
  assignmentScopeInstruction,
  ASSIGNMENT_SCOPE_OTHER_ASSIGNMENTS,
  ASSIGNMENT_SCOPE_QUOTE_CHARACTERS,
  assignmentScopeRequest,
  assignmentScopeSource,
  parseAssignmentScope,
  parseAssignmentScopeCheck,
} from "../src/index.js";

const ownerWords = [
  { at: "2026-12-22T01:00:00.000Z", text: "모두에게\n  고쳐 주세요." },
  { at: "2026-12-22T02:00:00.000Z", text: "좋아요." },
];
const subject = {
  ownerWords,
  assignment: { title: "Rust 폴더", doneWhen: "Rust만 줄어요" },
  otherAssignments: Array.from({ length: 20 }, (_, n) => `work ${n}`),
};
const narrower = { schemaVersion: 1, verdict: "narrower", quote: "고쳐", leftOut: "나머지" };

describe("the contract of judging an assignment's scope (ADR-0883)", () => {
  it("asks both providers in the shape they accept", () => {
    for (const [request, instruction] of [
      [assignmentScopeRequest(subject), assignmentScopeInstruction],
      [
        assignmentScopeCheckRequest({ subject, source: ownerWords[0]!, leftOut: "나머지" }),
        assignmentScopeCheckInstruction,
      ],
    ] as const) {
      assertProviderOutputSchemaForSource(request.responseContract.schema, "assignment scope");
      assertProviderPromptAsksNoHashCopy(instruction, "assignment scope");
      expect(request.otherAssignments).toHaveLength(ASSIGNMENT_SCOPE_OTHER_ASSIGNMENTS);
      expect(request.otherAssignments).toContain("work 19");
    }
  });

  it("finds the message a quote comes from, spacing aside", () => {
    expect(assignmentScopeSource(ownerWords, "모두에게 고쳐 주세요.")).toBe(ownerWords[0]);
    expect(assignmentScopeSource(ownerWords, "싫어요.")).toBeNull();
    expect(assignmentScopeSource(ownerWords, "  ")).toBeNull();
  });

  it("reads an answer only as its contract says", () => {
    expect(parseAssignmentScope(narrower)).toEqual({
      verdict: "narrower",
      quote: "고쳐",
      leftOut: "나머지",
    });
    expect(
      parseAssignmentScope({ schemaVersion: 1, verdict: "covers", quote: "", leftOut: "" }),
    ).toEqual({ verdict: "covers" });
    for (const wrong of [
      null,
      { ...narrower, schemaVersion: 2 },
      { ...narrower, verdict: "wider" },
      { ...narrower, quote: " " },
      { ...narrower, leftOut: "" },
      { ...narrower, quote: "가".repeat(ASSIGNMENT_SCOPE_QUOTE_CHARACTERS + 1) },
    ])
      expect(() => parseAssignmentScope(wrong)).toThrow(TypeError);
    expect(parseAssignmentScopeCheck({ schemaVersion: 1, verdict: "not_narrower" })).toBe(
      "not_narrower",
    );
    expect(() => parseAssignmentScopeCheck({ schemaVersion: 1, verdict: "covers" })).toThrow(
      TypeError,
    );
  });
});

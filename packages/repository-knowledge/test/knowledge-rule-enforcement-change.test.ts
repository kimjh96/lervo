import { describe, expect, it } from "vitest";

import {
  knowledgeRuleEnforcementChangeProblem,
  knowledgeRuleEnforcementDenies,
  type KnowledgeRuleEnforcement,
  type KnowledgeRuleEnforcementPoint,
} from "../src/index.js";

const profile = (...points: KnowledgeRuleEnforcementPoint[]): KnowledgeRuleEnforcement => ({
  basedOn: `sha256:${"a".repeat(64)}`,
  points,
  none: points.length === 0 ? "policy" : null,
  noMechanism: [],
  by: "lervo",
  evidenceRefs: [],
  decidedAt: "2026-12-08T00:00:00.000Z",
});

const pathDenial = { point: "tool_call", check: "deny path ~/orca" } as const;
const moveDenial = { point: "work_record", check: "deny codex_implementation" } as const;
const delivered = { point: "tool_call", check: "what the turn judge reads" } as const;
const review = { point: "review", check: "" } as const;

describe("a profile written over the one a rule has (ADR-0743, pli_df9187ad)", () => {
  it("names a denial only for a call or move check Lervo runs", () => {
    expect(knowledgeRuleEnforcementDenies(pathDenial)).toBe(true);
    expect(knowledgeRuleEnforcementDenies(moveDenial)).toBe(true);
    expect(knowledgeRuleEnforcementDenies(delivered)).toBe(false);
    expect(knowledgeRuleEnforcementDenies({ point: "tool_call", check: "deny nothing" })).toBe(
      false,
    );
    // A denial ADR-0808 retired refuses nothing, so a profile may leave it out.
    for (const check of ["deny github_review", "deny pull_request_title"])
      expect(knowledgeRuleEnforcementDenies({ point: "tool_call", check })).toBe(false);
    // The same text at another point is no denial.
    expect(knowledgeRuleEnforcementDenies({ point: "review", check: "deny path ~/orca" })).toBe(
      false,
    );
    expect(
      knowledgeRuleEnforcementDenies({ point: "work_record", check: "deny path ~/orca" }),
    ).toBe(false);
  });

  it("refuses a tool_call point with no check and a work_record point with no denial", () => {
    const empty = (point: KnowledgeRuleEnforcementPoint) =>
      knowledgeRuleEnforcementChangeProblem(undefined, profile(point), true);
    expect(empty({ point: "tool_call", check: "" })).toContain("point tool_call names no check");
    expect(empty({ point: "tool_call", check: "  " })).toContain("point tool_call names no check");
    expect(empty({ point: "work_record", check: "" })).toContain(
      "point work_record names no denial",
    );
    expect(empty({ point: "work_record", check: "a move that gives Codex work" })).toContain(
      "point work_record names no denial",
    );
    expect(empty(delivered)).toBeNull();
    expect(empty(pathDenial)).toBeNull();
    expect(empty(moveDenial)).toBeNull();
    // Other points keep an empty check: the turn judge or a reviewer reads them.
    expect(empty(review)).toBeNull();
    expect(empty({ point: "turn_words", check: "" })).toBeNull();
  });

  it("refuses leaving out a denial the rule holds unless the write drops it on purpose", () => {
    const before = profile(pathDenial, moveDenial, review);
    expect(knowledgeRuleEnforcementChangeProblem(before, profile(review), false)).toBe(
      "it leaves out tool_call: deny path ~/orca, work_record: deny codex_implementation, which the rule's profile denies now; name it again, or drop it on purpose",
    );
    expect(
      knowledgeRuleEnforcementChangeProblem(before, profile(pathDenial, review), false),
    ).toContain("it leaves out work_record: deny codex_implementation,");
    // A delivered check in the denial's place still leaves the denial out.
    expect(
      knowledgeRuleEnforcementChangeProblem(before, profile(delivered, moveDenial), false),
    ).toContain("it leaves out tool_call: deny path ~/orca,");
    expect(knowledgeRuleEnforcementChangeProblem(before, profile(), false)).toContain(
      "it leaves out",
    );
    expect(knowledgeRuleEnforcementChangeProblem(before, profile(review), true)).toBeNull();
    expect(
      knowledgeRuleEnforcementChangeProblem(before, profile(moveDenial, pathDenial), false),
    ).toBeNull();
    // A check that only delivers the rule is no denial, so it may change freely.
    expect(
      knowledgeRuleEnforcementChangeProblem(profile(delivered), profile(review), false),
    ).toBeNull();
    expect(knowledgeRuleEnforcementChangeProblem(undefined, profile(review), false)).toBeNull();
  });
});

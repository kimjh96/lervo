import { describe, expect, it } from "vitest";

import {
  canonicalJson,
  KNOWLEDGE_RULE_CONFLICT_TASK,
  knowledgeRuleConflictRequest,
  parseKnowledgeRuleConflictResponse,
  sha256,
} from "../src/index.js";

const ids = { older: `rule_${"1".repeat(24)}`, newer: `rule_${"2".repeat(24)}` };
const answer = {
  schemaVersion: 2,
  sharedScope: true,
  relation: "contradict",
  citations: [
    { rule: "older", sentence: "Move every project." },
    { rule: "newer", sentence: "Do not move the projects." },
  ],
  olderRemains: ["Keep the registry."],
};

describe("the provider contract of the owner rule conflict check (ADR-0782)", () => {
  it("sends the two rules as older and newer, with no rule ID", () => {
    const request = knowledgeRuleConflictRequest({
      older: { text: "# Old\n\nMove every project." },
      newer: { text: "# New\n\nDo not move the projects." },
    });
    expect(request).toMatchObject({
      schemaVersion: 1,
      task: KNOWLEDGE_RULE_CONFLICT_TASK,
      olderRule: { text: "# Old\n\nMove every project." },
      newerRule: { text: "# New\n\nDo not move the projects." },
    });
    expect(JSON.stringify(request)).not.toMatch(/rule_[0-9a-f]{24}/u);
  });

  it("maps the answer onto the two rule IDs, its reference the digest of the answer", () => {
    expect(parseKnowledgeRuleConflictResponse(answer, ids)).toEqual({
      ruleIds: [ids.older, ids.newer],
      sharedScope: true,
      relation: "contradict",
      citations: [
        { ruleId: ids.older, sentence: "Move every project." },
        { ruleId: ids.newer, sentence: "Do not move the projects." },
      ],
      olderRemains: ["Keep the registry."],
      checkRef: sha256(canonicalJson(answer)),
    });
  });

  it("refuses an answer out of contract", () => {
    const citation = answer.citations[0]!;
    for (const invalid of [
      null,
      [],
      { ...answer, schemaVersion: 1 },
      { ...answer, sharedScope: "yes" },
      { ...answer, relation: "replaces" },
      { ...answer, citations: "none" },
      { ...answer, citations: Array.from({ length: 9 }, () => citation) },
      { ...answer, citations: [{ rule: "both", sentence: "x" }] },
      { ...answer, citations: [{ rule: "older", sentence: "" }] },
      { ...answer, citations: [{ rule: "older", sentence: "x".repeat(601) }] },
      { ...answer, citations: [null] },
      { ...answer, olderRemains: undefined },
      { ...answer, olderRemains: "Keep the registry." },
      { ...answer, olderRemains: [""] },
      { ...answer, olderRemains: ["x".repeat(601)] },
      { ...answer, olderRemains: Array.from({ length: 9 }, () => "Keep the registry.") },
    ])
      expect(() => parseKnowledgeRuleConflictResponse(invalid, ids)).toThrow(
        /^The rule conflict check /u,
      );
  });
});

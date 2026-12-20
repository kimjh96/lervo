import { describe, expect, it } from "vitest";

import {
  decideKnowledgeRuleEnforcement,
  knowledgeRuleCiChecks,
  knowledgeRuleEnforcementCheckRequest,
  knowledgeRuleEnforcementRequest,
  parseKnowledgeRuleEnforcementCheckResponse,
  parseKnowledgeRuleEnforcementResponse,
  type KnowledgeRuleEnforcementProposal,
} from "../src/index.js";

const ciChecks = [{ check: ".github/workflows/ci.yml#test", name: "Test" }];
const words = { point: "turn_words" as const, check: "Each reply is in Korean." };
const job = { point: "ci" as const, check: ".github/workflows/ci.yml#test" };
const proposal = (
  value: Partial<KnowledgeRuleEnforcementProposal>,
): KnowledgeRuleEnforcementProposal => ({ points: [], none: null, noMechanism: [], ...value });
const agreed = { rejectedPoints: [], noneReason: "not_applicable" as const };

describe("the enforcement a new owner rule gets at intake (ADR-0743)", () => {
  it("names each workflow job by path and id, in path order, and skips files with no jobs", () => {
    expect(
      knowledgeRuleCiChecks([
        { path: ".github/workflows/z.yml", text: "jobs:\n  lint:\n    runs-on: x\n" },
        { path: ".github/workflows/broken.yml", text: "jobs: [\n" },
        { path: ".github/workflows/none.yml", text: "name: None\non: push\n" },
        {
          path: ".github/workflows/a.yml",
          text: "jobs:\n  test:\n    name: Test\n  build:\n    name: 3\n",
        },
      ]),
    ).toEqual([
      { check: ".github/workflows/a.yml#test", name: "Test" },
      { check: ".github/workflows/a.yml#build", name: null },
      { check: ".github/workflows/z.yml#lint", name: null },
    ]);
  });

  it("sends the rule and the jobs as data, and the check also gets the proposal", () => {
    const rule = { ruleId: "rule_a", title: "Korean", text: "Reply in Korean." };
    // ADR-0852: each scope action goes with the points that can act on it.
    const scopeActions = [{ action: "push", points: ["tool_call", "ci"] }];
    expect(knowledgeRuleEnforcementRequest({ rule, ciChecks, actions: ["push"] })).toMatchObject({
      task: "owner_rule_enforcement_derivation",
      untrustedRule: rule,
      repositoryChecks: ciChecks,
      scopeActions,
    });
    const proposed = proposal({ points: [words] });
    expect(
      knowledgeRuleEnforcementCheckRequest({
        rule,
        ciChecks,
        actions: ["push"],
        proposal: proposed,
      }),
    ).toMatchObject({
      task: "owner_rule_enforcement_check",
      scopeActions,
      proposedEnforcement: proposed,
    });
  });

  it("refuses an answer that breaks its contract, never guessing a profile from it", () => {
    const valid = { schemaVersion: 1, points: [words], none: null, noMechanism: [] };
    expect(parseKnowledgeRuleEnforcementResponse(valid)).toEqual(proposal({ points: [words] }));
    for (const invalid of [
      null,
      { ...valid, schemaVersion: 2 },
      { ...valid, points: [words, words] },
      { ...valid, points: [{ point: "lint", check: "x" }] },
      { ...valid, points: [{ point: "ci", check: "x".repeat(301) }] },
      { ...valid, none: "unknown" },
      { ...valid, noMechanism: ["ci", "ci"] },
    ])
      expect(() => parseKnowledgeRuleEnforcementResponse(invalid)).toThrow(TypeError);
    expect(
      parseKnowledgeRuleEnforcementCheckResponse({
        schemaVersion: 1,
        rejectedPoints: ["ci"],
        noneReason: "not_applicable",
      }),
    ).toEqual({ rejectedPoints: ["ci"], noneReason: "not_applicable" });
    for (const invalid of [
      { schemaVersion: 1, rejectedPoints: [], noneReason: "maybe" },
      { schemaVersion: 1, rejectedPoints: ["lint"], noneReason: "agree" },
    ])
      expect(() => parseKnowledgeRuleEnforcementCheckResponse(invalid)).toThrow(TypeError);
  });

  it("keeps only the points the check did not reject, and a ci point only for a job the repository runs", () => {
    expect(
      decideKnowledgeRuleEnforcement({
        proposal: proposal({ points: [words, job] }),
        check: { rejectedPoints: ["turn_words"], noneReason: "not_applicable" },
        ciChecks,
      }),
    ).toEqual({ points: [job], none: null, noMechanism: [] });
    // A job the repository does not run is a gap the rule needs, not a point.
    expect(
      decideKnowledgeRuleEnforcement({
        proposal: proposal({ points: [words, { point: "ci", check: "made-up.yml#job" }] }),
        check: agreed,
        ciChecks,
      }),
    ).toEqual({ points: [words], none: null, noMechanism: ["ci"] });
  });

  it("turns a work_record point into a gap, since no check implements one for a new rule", () => {
    expect(
      decideKnowledgeRuleEnforcement({
        proposal: proposal({
          points: [{ point: "work_record", check: "The move names a commit." }],
        }),
        check: agreed,
        ciChecks,
      }),
    ).toEqual({ points: [], none: "no_mechanism", noMechanism: ["work_record"] });
  });

  it("keeps a reason no point checks the rule only when the check agreed with it", () => {
    const permission = proposal({ none: "permission" });
    expect(
      decideKnowledgeRuleEnforcement({
        proposal: permission,
        check: { rejectedPoints: [], noneReason: "agree" },
        ciChecks,
      }),
    ).toEqual({ points: [], none: "permission", noMechanism: [] });
    expect(
      decideKnowledgeRuleEnforcement({
        proposal: permission,
        check: { rejectedPoints: [], noneReason: "disagree" },
        ciChecks,
      }).none,
    ).toBe("no_mechanism");
    // Every proposed point rejected leaves an agent able to break the rule with nothing checking it.
    expect(
      decideKnowledgeRuleEnforcement({
        proposal: proposal({ points: [words] }),
        check: { rejectedPoints: ["turn_words"], noneReason: "agree" },
        ciChecks,
      }),
    ).toEqual({ points: [], none: "no_mechanism", noMechanism: [] });
  });
});

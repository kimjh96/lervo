import { describe, expect, it } from "vitest";

import {
  conflictPairsToCheck,
  decideFromConflictCheck,
  decideKnowledgeRuleChange,
  scopeDormancyRequests,
  scopeGoneRequests,
  sha256,
  verifiedConflictEvidence,
  type KnowledgeRuleLifecycle,
  type KnowledgeRuleScopeState,
} from "../src/index.js";

const active: KnowledgeRuleLifecycle = {
  ruleId: "rule_a",
  state: "active",
  weight: "normal",
  raisedByLervo: false,
  dormantBecause: null,
  supersededBy: null,
  retiredBecause: null,
};
const evidence = ["evt_1"];

describe("rule state and weight changes (ADR-0687, rule lifecycle)", () => {
  it("refuses a change Lervo makes without evidence, and any change for disuse", () => {
    expect(
      decideKnowledgeRuleChange(active, {
        kind: "state",
        toState: "dormant",
        reason: "scope_unmatched",
        by: "lervo",
        evidenceRefs: [],
      }),
    ).toEqual({ outcome: "refused", refusal: "evidence_required" });
    expect(
      decideKnowledgeRuleChange(active, {
        kind: "state",
        toState: "dormant",
        reason: "scope_unmatched",
        by: "lervo",
        evidenceRefs: ["the classifier said so"],
      }),
    ).toEqual({ outcome: "refused", refusal: "evidence_invalid" });
    for (const request of [
      { kind: "state", toState: "dormant", reason: "unused", by: "lervo", evidenceRefs: evidence },
      {
        kind: "weight",
        toWeight: "reference",
        reason: "unused",
        by: "lervo",
        evidenceRefs: evidence,
      },
    ] as const)
      expect(decideKnowledgeRuleChange(active, request)).toEqual({
        outcome: "refused",
        refusal: "disuse_measurement_off",
      });
  });

  it("follows the states: dormancy, superseding, retiring, and restore without retyping", () => {
    const dormant = decideKnowledgeRuleChange(active, {
      kind: "state",
      toState: "dormant",
      reason: "scope_unmatched",
      by: "lervo",
      evidenceRefs: evidence,
    });
    expect(dormant).toMatchObject({ outcome: "change", from: "active", to: "dormant" });
    const asleep = (dormant as { next: KnowledgeRuleLifecycle }).next;
    expect(asleep.dormantBecause).toBe("scope_unmatched");
    // A required rule never goes dormant by itself.
    expect(
      decideKnowledgeRuleChange(
        { ...active, weight: "required" },
        {
          kind: "state",
          toState: "dormant",
          reason: "scope_unmatched",
          by: "lervo",
          evidenceRefs: evidence,
        },
      ),
    ).toEqual({ outcome: "refused", refusal: "required_never_dormant_by_itself" });
    // Superseding names a successor other than the rule itself.
    expect(
      decideKnowledgeRuleChange(active, {
        kind: "state",
        toState: "superseded",
        reason: "conflict_check",
        by: "lervo",
        evidenceRefs: evidence,
      }),
    ).toEqual({ outcome: "refused", refusal: "successor_required" });
    // A reason that does not lead there is refused: a dormant rule is not retired as merged.
    expect(
      decideKnowledgeRuleChange(asleep, {
        kind: "state",
        toState: "retired",
        reason: "merged",
        by: "lervo",
        evidenceRefs: evidence,
      }),
    ).toEqual({ outcome: "refused", refusal: "transition_invalid" });
    const retired = decideKnowledgeRuleChange(active, {
      kind: "state",
      toState: "retired",
      reason: "owner_said",
      by: "owner",
      evidenceRefs: [],
    });
    expect(retired).toMatchObject({ outcome: "change", next: { retiredBecause: "owner_said" } });
    const restored = decideKnowledgeRuleChange((retired as { next: KnowledgeRuleLifecycle }).next, {
      kind: "state",
      toState: "active",
      reason: "restored",
      by: "owner",
      evidenceRefs: [],
    });
    expect(restored).toMatchObject({
      outcome: "change",
      next: { state: "active", retiredBecause: null, supersededBy: null },
    });
  });

  it("raises a weight only on three violations and lowers only what Lervo raised", () => {
    const raise = (refs: string[]) =>
      decideKnowledgeRuleChange(active, {
        kind: "weight",
        toWeight: "required",
        reason: "violations",
        by: "lervo",
        evidenceRefs: refs,
      });
    expect(raise(["evt_1", "evt_2"])).toEqual({
      outcome: "refused",
      refusal: "violations_required",
    });
    const raised = raise(["evt_1", "evt_2", "evt_3"]);
    expect(raised).toMatchObject({
      outcome: "change",
      next: { weight: "required", raisedByLervo: true },
    });
    const lower = (rule: KnowledgeRuleLifecycle) =>
      decideKnowledgeRuleChange(rule, {
        kind: "weight",
        toWeight: "normal",
        reason: "violations_stopped",
        by: "lervo",
        evidenceRefs: evidence,
      });
    expect(lower((raised as { next: KnowledgeRuleLifecycle }).next)).toMatchObject({
      outcome: "change",
      next: { weight: "normal", raisedByLervo: false },
    });
    // A rule the owner made required stays required.
    expect(lower({ ...active, weight: "required" })).toEqual({
      outcome: "refused",
      refusal: "not_raised_by_lervo",
    });
  });
});

describe("the pairwise conflict check (ADR-0687, rule lifecycle)", () => {
  const older = { ruleId: "rule_old", text: "# Hosts\n\nRun maintenance on the Mac only.\n" };
  const newer = {
    ruleId: "rule_new",
    text: "# Hosts\n\nRun maintenance on WSL, with the Mac as failover.\n",
    kind: "standing_rule_statement" as const,
  };
  const contradiction = {
    ruleIds: ["rule_old", "rule_new"] as const,
    sharedScope: true,
    relation: "contradict" as const,
    citations: [
      { ruleId: "rule_old", sentence: "Run maintenance on the Mac only." },
      { ruleId: "rule_new", sentence: "Run maintenance on WSL, with the Mac as failover." },
    ],
    checkRef: "evt_check",
  };

  it("supersedes the older rule only with citations found in both texts", () => {
    expect(decideFromConflictCheck({ older, newer, verdict: contradiction })).toEqual({
      kind: "state",
      toState: "superseded",
      reason: "newer_statement",
      by: "lervo",
      supersededBy: "rule_new",
      evidenceRefs: [
        "evt_check",
        sha256("Run maintenance on the Mac only."),
        sha256("Run maintenance on WSL, with the Mac as failover."),
      ],
    });
    // A citation that is not in the rule decides nothing.
    const invented = {
      ...contradiction,
      citations: [{ ruleId: "rule_old", sentence: "Never use WSL." }, contradiction.citations[1]!],
    };
    expect(verifiedConflictEvidence(invented, older, newer)).toBeNull();
    expect(decideFromConflictCheck({ older, newer, verdict: invented })).toBeNull();
    // A verdict about another pair decides nothing for this one.
    expect(
      decideFromConflictCheck({
        older,
        newer,
        verdict: { ...contradiction, ruleIds: ["rule_old", "rule_other"] },
      }),
    ).toBeNull();
  });

  it("merges repeats, and lets no remark, task, decision, or other scope supersede", () => {
    expect(
      decideFromConflictCheck({ older, newer, verdict: { ...contradiction, relation: "repeat" } }),
    ).toMatchObject({ reason: "merged", supersededBy: "rule_new" });
    expect(
      decideFromConflictCheck({
        older,
        newer: { ...newer, kind: "active_rule" },
        verdict: contradiction,
      }),
    ).toMatchObject({ reason: "conflict_check" });
    for (const kind of ["task_instruction", "decision"] as const)
      expect(
        decideFromConflictCheck({ older, newer: { ...newer, kind }, verdict: contradiction }),
      ).toBeNull();
    expect(
      decideFromConflictCheck({ older, newer, verdict: { ...contradiction, sharedScope: false } }),
    ).toBeNull();
    expect(
      decideFromConflictCheck({
        older,
        newer,
        verdict: { ...contradiction, relation: "unrelated", citations: [] },
      }),
    ).toBeNull();
  });

  it("checks every pair a classifier listed, and nothing else", () => {
    expect(conflictPairsToCheck("rule_new", ["rule_a", "rule_b", "rule_a", "rule_new"])).toEqual([
      ["rule_a", "rule_new"],
      ["rule_b", "rule_new"],
    ]);
  });
});

describe("scope-based dormancy and retirement (ADR-0687, rule lifecycle)", () => {
  const scoped = (ruleId: string, paths: string[], weight: "normal" | "required" = "normal") =>
    ({
      ...active,
      ruleId,
      weight,
      scope: { paths, roles: [], phases: [], actions: [] },
    }) satisfies KnowledgeRuleScopeState;
  const now = new Date("2026-12-01T00:00:00Z");
  const old = { at: "2026-09-01T00:00:00Z", eventRef: "evt_last" };
  const recent = { at: "2026-11-20T00:00:00Z", eventRef: "evt_recent" };

  it("puts a scoped rule unmatched for 60 days to sleep, never an unscoped or required one", () => {
    const rules = [
      scoped("rule_stale", ["apps/**"]),
      scoped("rule_fresh", ["apps/**"]),
      scoped("rule_required", ["apps/**"], "required"),
      scoped("rule_everywhere", []),
    ];
    const lastMatch = new Map([
      ["rule_stale", old],
      ["rule_fresh", recent],
      ["rule_required", old],
      ["rule_everywhere", old],
    ]);
    expect(scopeDormancyRequests({ rules, lastMatch, now })).toEqual([
      {
        ruleId: "rule_stale",
        request: {
          kind: "state",
          toState: "dormant",
          reason: "scope_unmatched",
          by: "lervo",
          evidenceRefs: ["evt_last"],
        },
      },
    ]);
  });

  it("retires a rule only when every path its scope names is gone", () => {
    const rules = [
      scoped("rule_gone", ["legacy/**"]),
      scoped("rule_half", ["legacy/**", "apps/**"]),
      scoped("rule_everywhere", []),
    ];
    expect(
      scopeGoneRequests({
        rules,
        repositoryPaths: ["apps/a.ts"],
        fileListDigest: sha256("apps/a.ts"),
      }),
    ).toEqual([
      {
        ruleId: "rule_gone",
        request: {
          kind: "state",
          toState: "retired",
          reason: "scope_gone",
          by: "lervo",
          evidenceRefs: [sha256("apps/a.ts")],
        },
      },
    ]);
  });
});

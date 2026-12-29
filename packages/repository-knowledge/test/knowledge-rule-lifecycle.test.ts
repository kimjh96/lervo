import { describe, expect, it } from "vitest";

import {
  conflictPairsToCheck,
  currentKnowledgeRuleProfile,
  decideFromConflictCheck,
  decideKnowledgeRuleChange,
  initialKnowledgeRuleProfile,
  knowledgeRuleProfile,
  ownerStatedKnowledgeRuleProfile,
  sha256,
  unverifiedKnowledgeRuleViolations,
  verifiedConflictEvidence,
  type KnowledgeRuleLifecycle,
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

  it("restores an active rule only when sentences of it were replaced", () => {
    const restore = { kind: "state", toState: "active", reason: "restored", by: "owner" } as const;
    const decide = (rule: KnowledgeRuleLifecycle) =>
      decideKnowledgeRuleChange(rule, { ...restore, evidenceRefs: evidence });
    const replacedParts = [{ by: "rule_b", sentences: ["Ask first."], checkRef: "sha256:c" }];
    expect(decide(active)).toEqual({ outcome: "refused", refusal: "unchanged" });
    expect(decide({ ...active, replacedParts: [] })).toMatchObject({ refusal: "unchanged" });
    expect(decide({ ...active, replacedParts })).toEqual({
      outcome: "change",
      next: active,
      from: "active",
      to: "active",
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
    // Only the owner retires a rule because the owner said so; Lervo, with evidence or not, cannot.
    expect(
      decideKnowledgeRuleChange(active, {
        kind: "state",
        toState: "retired",
        reason: "owner_said",
        by: "lervo",
        evidenceRefs: evidence,
      }),
    ).toEqual({ outcome: "refused", refusal: "owner_words_required" });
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

describe("evidence and the rule text a profile was decided on (ADR-0687, rule lifecycle)", () => {
  it("counts each reference once, so one violation named three times raises nothing", () => {
    expect(
      decideKnowledgeRuleChange(active, {
        kind: "weight",
        toWeight: "required",
        reason: "violations",
        by: "lervo",
        evidenceRefs: ["evt_1", "evt_1", "evt_1"],
      }),
    ).toEqual({ outcome: "refused", refusal: "violations_required" });
  });

  it("verifies each violation is this rule's, recorded, and within 30 days", () => {
    const now = new Date("2026-12-01T10:00:00.000Z");
    const events = new Map([
      [
        "evt_recent",
        {
          type: "knowledge.rule.violation_observed",
          payload: { ruleId: "rule_a", occurredAt: "2026-11-30T10:00:00.000Z" },
        },
      ],
      [
        "evt_other",
        {
          type: "knowledge.rule.violation_observed",
          payload: { ruleId: "rule_b", occurredAt: "2026-11-30T10:00:00.000Z" },
        },
      ],
      [
        "evt_old",
        {
          type: "knowledge.rule.violation_observed",
          payload: { ruleId: "rule_a", occurredAt: "2026-10-31T09:59:59.000Z" },
        },
      ],
      [
        "evt_ack",
        {
          type: "knowledge.acknowledged",
          payload: { ruleId: "rule_a", occurredAt: "2026-11-30T10:00:00.000Z" },
        },
      ],
    ]);
    const lookup = (eventId: string) => events.get(eventId) ?? null;
    expect(
      unverifiedKnowledgeRuleViolations(
        "rule_a",
        ["evt_recent", "evt_recent", "evt_other", "evt_old", "evt_ack", "evt_missing"],
        lookup,
        now,
      ),
    ).toEqual(["evt_other", "evt_old", "evt_ack", "evt_missing"]);
    // The same check result recorded again, at another time, is one violation, not two.
    const seen = (eventId: string, occurredAt: string, evidenceRef = "chk_1") =>
      [
        eventId,
        {
          type: "knowledge.rule.violation_observed",
          payload: { ruleId: "rule_a", source: "check_failed", evidenceRef, occurredAt },
        },
      ] as const;
    const repeated = new Map([
      seen("evt_first", "2026-11-30T09:00:00.000Z"),
      seen("evt_again", "2026-11-30T10:00:00.000Z"),
      seen("evt_third", "2026-11-30T11:00:00.000Z"),
      seen("evt_distinct", "2026-11-30T11:00:00.000Z", "chk_2"),
    ]);
    expect(
      unverifiedKnowledgeRuleViolations(
        "rule_a",
        ["evt_first", "evt_again", "evt_third", "evt_distinct"],
        (eventId) => repeated.get(eventId) ?? null,
        now,
      ),
    ).toEqual(["evt_again", "evt_third"]);
  });

  it("lets the owner's rewrite of a rule decide its state, scope, and stated weight again", () => {
    const before = knowledgeRuleProfile(
      "rule_a",
      "---\nlervo:\n  durableInstruction:\n    scope:\n      paths: [apps/**]\n---\n\n# Rule\n\nText.\n",
      sha256("before"),
    )!;
    const after = knowledgeRuleProfile(
      "rule_a",
      "---\nlervo:\n  durableInstruction:\n    weight: reference\n    scope:\n      paths: [packages/**]\n---\n\n# Rule\n\nNew text.\n",
      sha256("after"),
    )!;
    const unweighted = knowledgeRuleProfile(
      "rule_a",
      "---\nlervo:\n  durableInstruction:\n    scope:\n      paths: [packages/**]\n---\n\n# Rule\n\nOther text.\n",
      sha256("unweighted"),
    )!;
    expect([after.weightStated, unweighted.weightStated]).toEqual([true, false]);
    const dormant = {
      ...initialKnowledgeRuleProfile(before),
      state: "dormant" as const,
      dormantBecause: "scope_unmatched" as const,
    };
    // The same text: the profile holds.
    expect(currentKnowledgeRuleProfile(before, dormant)).toBe(dormant);
    // An owner statement of new text is the owner stating the rule again: it is active, with
    // the new scope and weight, and says what it changed for the version's events.
    expect(ownerStatedKnowledgeRuleProfile(after, dormant)).toMatchObject({
      profile: {
        basedOn: sha256("after"),
        state: "active",
        dormantBecause: null,
        weight: "reference",
        scope: { paths: ["packages/**"] },
      },
      state: { fromState: "dormant", toState: "active" },
      weight: { fromWeight: "normal", toWeight: "reference" },
    });
    for (const inactive of [
      { ...dormant, state: "superseded" as const, dormantBecause: null, supersededBy: "rule_b" },
      {
        ...dormant,
        state: "retired" as const,
        dormantBecause: null,
        retiredBecause: "scope_gone" as const,
      },
    ])
      expect(ownerStatedKnowledgeRuleProfile(after, inactive).profile).toMatchObject({
        state: "active",
        supersededBy: null,
        retiredBecause: null,
      });
    const raised = {
      ...dormant,
      state: "active" as const,
      dormantBecause: null,
      weight: "required" as const,
      raisedByLervo: true,
    };
    // A weight the owner writes wins over one Lervo raised on violations.
    expect(ownerStatedKnowledgeRuleProfile(after, raised)).toMatchObject({
      profile: { weight: "reference", raisedByLervo: false },
      state: null,
    });
    // A rewrite that names no weight keeps the raise, which Lervo may still lower.
    expect(ownerStatedKnowledgeRuleProfile(unweighted, raised)).toMatchObject({
      profile: { weight: "required", raisedByLervo: true, scope: { paths: ["packages/**"] } },
      weight: null,
    });
    // A rule the store did not hold starts from null.
    expect(ownerStatedKnowledgeRuleProfile(after, null)).toMatchObject({
      state: { fromState: null, toState: "active" },
      weight: null,
    });
  });

  it("moves only basedOn and scope when bytes change without the owner (pli_7a29c70d)", () => {
    const before = knowledgeRuleProfile(
      "rule_a",
      "---\nlervo:\n  durableInstruction:\n    scope:\n      paths: [apps/**]\n---\n\n# Rule\n\nText.\n",
      sha256("before"),
    )!;
    // A migration import, a formatter, or a Lervo write: the text even names another weight.
    const reformatted = knowledgeRuleProfile(
      "rule_a",
      "---\nlervo:\n  durableInstruction:\n    weight: reference\n    scope:\n      paths: [packages/**]\n---\n\n# Rule\n\nText.\n\n",
      sha256("reformatted"),
    )!;
    const dormant = {
      ...initialKnowledgeRuleProfile(before),
      state: "dormant" as const,
      dormantBecause: "scope_unmatched" as const,
    };
    expect(currentKnowledgeRuleProfile(reformatted, dormant)).toEqual({
      ...dormant,
      basedOn: sha256("reformatted"),
      scope: { paths: ["packages/**"], roles: [], phases: [], actions: [] },
    });
    const raised = {
      ...dormant,
      state: "active" as const,
      dormantBecause: null,
      weight: "required" as const,
      raisedByLervo: true,
    };
    expect(currentKnowledgeRuleProfile(reformatted, raised)).toMatchObject({
      state: "active",
      weight: "required",
      raisedByLervo: true,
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
    olderRemains: [],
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

describe("a rule whose request ended (rule lifecycle, The rule review)", () => {
  const ended = { kind: "state", toState: "retired", reason: "ended", by: "lervo" } as const;
  const part = {
    sentences: ["Move every project."],
    endsWhen: "Every project was moved.",
    checkRef: "evt_1",
  };

  it("retires it on evidence, from active or dormant only", () => {
    expect(decideKnowledgeRuleChange(active, { ...ended, evidenceRefs: evidence })).toMatchObject({
      outcome: "change",
      next: { state: "retired", retiredBecause: "ended", supersededBy: null },
    });
    expect(decideKnowledgeRuleChange(active, { ...ended, evidenceRefs: [] })).toEqual({
      outcome: "refused",
      refusal: "evidence_required",
    });
    expect(
      decideKnowledgeRuleChange(
        { ...active, state: "superseded", supersededBy: "rule_b" },
        { ...ended, evidenceRefs: evidence },
      ),
    ).toEqual({ outcome: "refused", refusal: "transition_invalid" });
  });

  it("applies whole again when it is restored, in force or retired", () => {
    const restored = { kind: "state", toState: "active", reason: "restored", by: "owner" } as const;
    const taken: KnowledgeRuleLifecycle[] = [
      { ...active, endedParts: [part] },
      { ...active, state: "retired", retiredBecause: "ended", endedParts: [part] },
    ];
    for (const rule of taken) {
      const decision = decideKnowledgeRuleChange(rule, { ...restored, evidenceRefs: [] });
      expect(decision).toMatchObject({ outcome: "change", next: { state: "active" } });
      expect(decision.outcome === "change" && "endedParts" in decision.next).toBe(false);
    }
    expect(decideKnowledgeRuleChange(active, { ...restored, evidenceRefs: [] })).toEqual({
      outcome: "refused",
      refusal: "unchanged",
    });
  });
});

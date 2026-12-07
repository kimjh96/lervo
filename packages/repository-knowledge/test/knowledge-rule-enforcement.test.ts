import { describe, expect, it } from "vitest";

import {
  currentKnowledgeRuleProfile,
  knowledgeRuleEnforcementInEffect,
  knowledgeRuleEnforcementLines,
  knowledgeRuleEnforcementProblem,
  knowledgeRuleJudgedAtStop,
  knowledgeRuleProfile,
  knowledgeRuleUnenforced,
  parseKnowledgeRuleProfile,
  serializeKnowledgeRuleProfile,
  withStoredKnowledgeRuleProfile,
  type KnowledgeRuleEnforcement,
  type KnowledgeRuleProfile,
  type StoredKnowledgeRuleProfile,
} from "../src/index.js";

const hash = (letter: string) => `sha256:${letter.repeat(64)}`;
const enforcement = (extra: Partial<KnowledgeRuleEnforcement> = {}): KnowledgeRuleEnforcement => ({
  basedOn: hash("a"),
  points: [{ point: "turn_words", check: "the turn judge at Stop" }],
  none: null,
  noMechanism: [],
  by: "owner",
  evidenceRefs: [],
  decidedAt: "2026-12-06T00:00:00.000Z",
  ...extra,
});
const stored = (extra: Partial<StoredKnowledgeRuleProfile> = {}): StoredKnowledgeRuleProfile => ({
  schemaVersion: 1,
  ruleId: "rule_a",
  basedOn: hash("a"),
  state: "active",
  weight: "normal",
  raisedByLervo: false,
  scope: { paths: [], roles: [], phases: [], actions: [] },
  dormantBecause: null,
  supersededBy: null,
  retiredBecause: null,
  ...extra,
});

describe("an owner rule's enforcement profile (ADR-0743)", () => {
  it("accepts points or a reason, never both or neither", () => {
    expect(knowledgeRuleEnforcementProblem(enforcement())).toBeNull();
    expect(
      knowledgeRuleEnforcementProblem(enforcement({ points: [], none: "permission" })),
    ).toBeNull();
    expect(knowledgeRuleEnforcementProblem(enforcement({ none: "policy" }))).toContain(
      "not both or neither",
    );
    expect(knowledgeRuleEnforcementProblem(enforcement({ points: [] }))).toContain(
      "not both or neither",
    );
  });

  it("refuses a point named twice, a ci point with no check, and a gap that is implemented", () => {
    const twice = enforcement({
      points: [
        { point: "review", check: "" },
        { point: "review", check: "again" },
      ],
    });
    expect(knowledgeRuleEnforcementProblem(twice)).toContain("named twice");
    expect(
      knowledgeRuleEnforcementProblem(enforcement({ points: [{ point: "ci", check: " " }] })),
    ).toContain("no workflow job or test file");
    expect(knowledgeRuleEnforcementProblem(enforcement({ noMechanism: ["turn_words"] }))).toContain(
      "both implemented and without a mechanism",
    );
    expect(
      knowledgeRuleEnforcementProblem(
        enforcement({ points: [{ point: "audit" as never, check: "" }] }),
      ),
    ).toContain("not one Lervo implements");
    expect(
      knowledgeRuleEnforcementProblem(enforcement({ none: "unknown" as never, points: [] })),
    ).toContain("not a reason");
  });

  it("refuses a profile not decided on a content hash, by someone else, or with a check too long", () => {
    expect(knowledgeRuleEnforcementProblem(enforcement({ basedOn: "sha256:abc" }))).toBe(
      "basedOn is not a content hash",
    );
    expect(knowledgeRuleEnforcementProblem(enforcement({ by: "lervo" }))).toBeNull();
    expect(knowledgeRuleEnforcementProblem(enforcement({ by: "agent" as never }))).toBe(
      "by is not owner or lervo",
    );
    const check = (length: number) =>
      enforcement({ points: [{ point: "turn_words", check: "x".repeat(length) }] });
    expect(knowledgeRuleEnforcementProblem(check(300))).toBeNull();
    expect(knowledgeRuleEnforcementProblem(check(301))).toBe(
      "point turn_words has no readable check",
    );
  });

  it("shows a rule no machine point checks, but not one that allows or is policy", () => {
    expect(knowledgeRuleUnenforced(undefined)).toBe("no_profile");
    expect(knowledgeRuleUnenforced(enforcement())).toBeNull();
    expect(knowledgeRuleUnenforced(enforcement({ points: [{ point: "review", check: "" }] }))).toBe(
      "review_only",
    );
    expect(
      knowledgeRuleUnenforced(
        enforcement({
          points: [
            { point: "review", check: "" },
            { point: "ci", check: "pnpm ade:check" },
          ],
        }),
      ),
    ).toBeNull();
    expect(knowledgeRuleUnenforced(enforcement({ points: [], none: "no_mechanism" }))).toBe(
      "no_mechanism",
    );
    expect(knowledgeRuleUnenforced(enforcement({ points: [], none: "permission" }))).toBeNull();
    expect(knowledgeRuleUnenforced(enforcement({ points: [], none: "policy" }))).toBeNull();
  });

  it("sends the judge a rule with turn words always, and one with a tool_call point only when delivered", () => {
    const toolCall = enforcement({ points: [{ point: "tool_call", check: "gh pr create" }] });
    expect(knowledgeRuleJudgedAtStop(undefined, false)).toBe(true);
    expect(knowledgeRuleJudgedAtStop(enforcement(), false)).toBe(true);
    expect(knowledgeRuleJudgedAtStop(toolCall, true)).toBe(true);
    expect(knowledgeRuleJudgedAtStop(toolCall, false)).toBe(false);
    // The judge reads a release turn's words for 4506, but only once a release call delivered it.
    const deliveredWords = enforcement({
      points: [
        { point: "tool_call", check: "release" },
        { point: "turn_words", check: "" },
      ],
    });
    expect(knowledgeRuleJudgedAtStop(deliveredWords, true)).toBe(true);
    expect(knowledgeRuleJudgedAtStop(deliveredWords, false)).toBe(false);
    expect(
      knowledgeRuleJudgedAtStop(enforcement({ points: [{ point: "review", check: "" }] }), true),
    ).toBe(false);
    expect(knowledgeRuleJudgedAtStop(enforcement({ points: [], none: "permission" }), true)).toBe(
      false,
    );
  });

  it("reads a tool_call point as no_mechanism for a rule with no narrower scope", () => {
    const toolCall = { point: "tool_call" as const, check: "a command under ~/orca" };
    const review = { point: "review" as const, check: "" };
    const words = { point: "turn_words" as const, check: "" };
    // 7f11: tool_call and review. Nothing selects an unscoped rule for a call, so review is left.
    const orca = enforcement({ points: [review, toolCall], noMechanism: ["ci"] });
    const inEffect = knowledgeRuleEnforcementInEffect(orca, true);
    expect(inEffect).toEqual({ ...orca, points: [review], noMechanism: ["ci", "tool_call"] });
    expect(knowledgeRuleUnenforced(inEffect)).toBe("review_only");
    expect(knowledgeRuleJudgedAtStop(inEffect, true)).toBe(false);
    // Only tool_call: no point is left, so the rule reads none (no_mechanism).
    const only = knowledgeRuleEnforcementInEffect(enforcement({ points: [toolCall] }), true);
    expect(only).toMatchObject({ points: [], none: "no_mechanism", noMechanism: ["tool_call"] });
    expect(knowledgeRuleEnforcementProblem(only)).toBeNull();
    expect(knowledgeRuleUnenforced(only)).toBe("no_mechanism");
    // tool_call and turn_words: the judge reads its words every turn, as for a turn_words rule.
    const both = knowledgeRuleEnforcementInEffect(enforcement({ points: [toolCall, words] }), true);
    expect(knowledgeRuleJudgedAtStop(both, false)).toBe(true);
    expect(knowledgeRuleUnenforced(both)).toBeNull();
    // A rule with a narrower scope, one without the point, and one with no profile are unchanged.
    expect(knowledgeRuleEnforcementInEffect(orca, false)).toBe(orca);
    expect(knowledgeRuleEnforcementInEffect(enforcement(), true)).toEqual(enforcement());
    expect(knowledgeRuleEnforcementInEffect(undefined, true)).toBeUndefined();
    expect(knowledgeRuleEnforcementInEffect(null, true)).toBeNull();
  });

  it("gives delivery the profile as it works for the rule's current scope", () => {
    const rule = knowledgeRuleProfile(
      "rule_a",
      "---\nlervo:\n  durableInstruction:\n    ruleId: rule_a\n---\n\n# Orca\n\nNothing under ~/orca.\n",
      hash("a"),
    )!;
    const decided = enforcement({
      points: [
        { point: "review", check: "" },
        { point: "tool_call", check: "" },
      ],
    });
    const unscoped = withStoredKnowledgeRuleProfile(rule, stored({ enforcement: decided }));
    expect(unscoped.enforcement).toMatchObject({
      points: [{ point: "review" }],
      noMechanism: ["tool_call"],
    });
    // A scope derived later lets calls select the rule, and the stored point works again.
    const scoped = withStoredKnowledgeRuleProfile(
      rule,
      stored({
        enforcement: decided,
        scope: { paths: [], roles: [], phases: [], actions: ["push"] },
      }),
    );
    expect(scoped.enforcement).toEqual(decided);
  });

  it("names each point, its gaps, and the reason a rule has none", () => {
    expect(
      knowledgeRuleEnforcementLines(
        enforcement({ points: [{ point: "review", check: "" }], noMechanism: ["ci"] }),
      ),
    ).toEqual(["review", "ci: no_mechanism"]);
    expect(knowledgeRuleEnforcementLines(enforcement({ points: [], none: "policy" }))).toEqual([
      "none (policy)",
    ]);
  });

  it("keeps the profile in the rule_profile item and refuses a malformed one", () => {
    const profile = stored({ enforcement: enforcement() });
    expect(parseKnowledgeRuleProfile(serializeKnowledgeRuleProfile(profile))).toEqual(profile);
    const malformed = { ...profile, enforcement: enforcement({ points: [], none: null }) };
    expect(parseKnowledgeRuleProfile(serializeKnowledgeRuleProfile(malformed))).toBeNull();
  });

  it("drops the profile when the rule's text changes, so the new text is decided again", () => {
    const rule = {
      ruleId: "rule_a",
      contentHash: hash("b"),
      scope: { paths: [], roles: [], phases: [], actions: [] },
    } as unknown as KnowledgeRuleProfile;
    const current = currentKnowledgeRuleProfile(rule, stored({ enforcement: enforcement() }));
    expect(current.basedOn).toBe(hash("b"));
    expect(current.enforcement).toBeUndefined();
    const same = currentKnowledgeRuleProfile(
      { ...rule, contentHash: hash("a") },
      stored({ enforcement: enforcement() }),
    );
    expect(same.enforcement).toEqual(enforcement());
  });
});

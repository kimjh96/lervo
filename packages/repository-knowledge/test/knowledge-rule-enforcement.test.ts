import { describe, expect, it } from "vitest";

import {
  currentKnowledgeRuleProfile,
  KNOWLEDGE_RULE_ACTION_POINTS,
  KNOWLEDGE_RULE_ACTIONS,
  knowledgeRuleDeliveredToken,
  knowledgeRuleEnforcementLines,
  knowledgeRuleEnforcementProblem,
  knowledgeRuleJudgedAtStop,
  knowledgeRuleUncoveredActions,
  knowledgeRuleUnenforced,
  parseKnowledgeRuleProfile,
  serializeKnowledgeRuleProfile,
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

  it("accepts only a decidedOn that names the text in basedOn", () => {
    const problem = (decidedOn: unknown) =>
      knowledgeRuleEnforcementProblem({ ...enforcement(), decidedOn });
    expect(problem(hash("a"))).toBeNull();
    expect(
      problem(
        knowledgeRuleDeliveredToken({
          contentHash: hash("a"),
          endedParts: [
            { sentences: ["Ask once."], endsWhen: "The trial is over.", checkRef: hash("c") },
          ],
        }),
      ),
    ).toBeNull();
    for (const other of [hash("b"), "", null, 1])
      expect(problem(other)).toContain("decidedOn is not told of the text in basedOn");
  });

  it("refuses a point named twice, a ci point with no check, and a gap that is implemented", () => {
    const twice = enforcement({
      points: [
        { point: "review", check: "" },
        { point: "review", check: "again" },
      ],
    });
    expect(knowledgeRuleEnforcementProblem(twice)).toContain("named twice");
    // ADR-0743: a tool_call check written as a denial names one Lervo implements, or is refused.
    expect(
      knowledgeRuleEnforcementProblem(
        enforcement({ points: [{ point: "tool_call", check: "deny path orca" }] }),
      ),
    ).toBe("point tool_call names a denial Lervo does not implement: deny path orca");
    expect(
      knowledgeRuleEnforcementProblem(
        enforcement({ points: [{ point: "tool_call", check: "deny path ~/orca" }] }),
      ),
    ).toBeNull();
    expect(
      knowledgeRuleEnforcementProblem(
        enforcement({ points: [{ point: "tool_call", check: "before gh pr create" }] }),
      ),
    ).toBeNull();
    // A work_record check written as a denial names a move denial Lervo implements, or is refused.
    expect(
      knowledgeRuleEnforcementProblem(
        enforcement({ points: [{ point: "work_record", check: "deny codex" }] }),
      ),
    ).toBe("point work_record names a denial Lervo does not implement: deny codex");
    expect(
      knowledgeRuleEnforcementProblem(
        enforcement({ points: [{ point: "work_record", check: "deny github_review" }] }),
      ),
    ).toBe("point work_record names a denial Lervo does not implement: deny github_review");
    expect(
      knowledgeRuleEnforcementProblem(
        enforcement({ points: [{ point: "work_record", check: "deny codex_implementation" }] }),
      ),
    ).toBeNull();
    expect(
      knowledgeRuleEnforcementProblem(
        enforcement({ points: [{ point: "tool_call", check: "deny codex_implementation" }] }),
      ),
    ).toBe("point tool_call names a denial Lervo does not implement: deny codex_implementation");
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
    expect(knowledgeRuleUnenforced(undefined, [])).toBe("no_profile");
    expect(knowledgeRuleUnenforced(enforcement(), [])).toBeNull();
    expect(
      knowledgeRuleUnenforced(enforcement({ points: [{ point: "review", check: "" }] }), []),
    ).toBe("review_only");
    expect(
      knowledgeRuleUnenforced(
        enforcement({
          points: [
            { point: "review", check: "" },
            { point: "ci", check: "pnpm ade:check" },
          ],
        }),
        [],
      ),
    ).toBeNull();
    expect(knowledgeRuleUnenforced(enforcement({ points: [], none: "no_mechanism" }), [])).toBe(
      "no_mechanism",
    );
    expect(knowledgeRuleUnenforced(enforcement({ points: [], none: "permission" }), [])).toBeNull();
    expect(knowledgeRuleUnenforced(enforcement({ points: [], none: "policy" }), [])).toBeNull();
  });

  it("names each scope action no point acts on, and shows the rule as scope_uncovered (ADR-0852)", () => {
    const reviewAndWords = enforcement({
      points: [
        { point: "review", check: "the reviewer judges whether the cause is gone" },
        { point: "turn_words", check: "the turn that reports a fix" },
      ],
    });
    // rule_5a3a21b0's profile: review acts on edit, the turn's words on assign and review.
    expect(knowledgeRuleUncoveredActions(["assign", "edit", "review"], reviewAndWords)).toEqual([]);
    expect(knowledgeRuleUncoveredActions(["push", "claim", "edit"], reviewAndWords)).toEqual([
      "push",
      "claim",
    ]);
    expect(knowledgeRuleUnenforced(reviewAndWords, ["push"])).toBe("scope_uncovered");
    // A gap named in noMechanism covers the action: it is shown with its reason.
    expect(
      knowledgeRuleUncoveredActions(
        ["push"],
        enforcement({ points: [{ point: "review", check: "" }], noMechanism: ["ci"] }),
      ),
    ).toEqual([]);
    // rule_3b62's profile: the gh pr review denial acts on review.
    expect(
      knowledgeRuleUncoveredActions(
        ["review"],
        enforcement({ points: [{ point: "tool_call", check: "deny github_review" }] }),
      ),
    ).toEqual([]);
    expect(
      knowledgeRuleUncoveredActions(["push"], enforcement({ points: [], none: "permission" })),
    ).toEqual([]);
    expect(knowledgeRuleUncoveredActions(["edit"], undefined)).toEqual(["edit"]);
    for (const action of KNOWLEDGE_RULE_ACTIONS)
      expect(KNOWLEDGE_RULE_ACTION_POINTS[action].length).toBeGreaterThan(0);
  });

  it("covers each action only by the points that look where it happens (ADR-0852)", () => {
    // Each point alone, against every action: the actions it covers are exactly the rows that
    // name it in the action-to-point map, so a row that gains or loses a point fails here
    // (review of #1931).
    const coveredBy = (point: KnowledgeRuleEnforcement["points"][number]["point"]) =>
      KNOWLEDGE_RULE_ACTIONS.filter(
        (action) =>
          knowledgeRuleUncoveredActions([action], enforcement({ points: [{ point, check: "x" }] }))
            .length === 0,
      ).sort();
    expect(coveredBy("tool_call")).toEqual([...KNOWLEDGE_RULE_ACTIONS].sort());
    expect(coveredBy("review")).toEqual(["commit", "edit", "pull_request", "release"]);
    expect(coveredBy("ci")).toEqual(["commit", "edit", "merge", "pull_request", "push", "release"]);
    expect(coveredBy("work_record")).toEqual(["assign", "claim", "review"]);
    expect(coveredBy("turn_words")).toEqual(["assign", "review"]);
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

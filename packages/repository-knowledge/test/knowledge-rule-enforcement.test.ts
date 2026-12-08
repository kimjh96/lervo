import { describe, expect, it } from "vitest";

import {
  currentKnowledgeRuleProfile,
  knowledgeRuleEnforcementLines,
  knowledgeRuleEnforcementProblem,
  knowledgeRuleJudgedAtStop,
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

  it("never sends the judge a rule only GitHub denials check, which refuse what they cannot read (ADR-0798)", () => {
    const denied = (...checks: string[]) =>
      enforcement({ points: checks.map((check) => ({ point: "tool_call" as const, check })) });
    expect(knowledgeRuleJudgedAtStop(denied("deny github_review"), true)).toBe(false);
    expect(knowledgeRuleJudgedAtStop(denied("deny pull_request_title"), true)).toBe(false);
    // A ci point beside the denial changes nothing: the judge still has nothing to see.
    expect(
      knowledgeRuleJudgedAtStop(
        enforcement({
          points: [
            { point: "ci", check: "commitlint" },
            { point: "tool_call", check: "deny pull_request_title" },
          ],
        }),
        true,
      ),
    ).toBe(false);
    // A path denial lets through what it cannot read, so the judge still reads the turn.
    expect(knowledgeRuleJudgedAtStop(denied("deny path ~/orca"), true)).toBe(true);
    // A check that only delivers the rule beside the denial still brings the judge the turn.
    expect(knowledgeRuleJudgedAtStop(denied("deny github_review", "gh pr review"), true)).toBe(
      true,
    );
    // The judge reads the turn's words for a rule with a turn_words point too.
    expect(
      knowledgeRuleJudgedAtStop(
        enforcement({
          points: [
            { point: "tool_call", check: "deny github_review" },
            { point: "turn_words", check: "" },
          ],
        }),
        true,
      ),
    ).toBe(true);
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

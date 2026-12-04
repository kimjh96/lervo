import { describe, expect, it } from "vitest";

import {
  currentKnowledgeRuleProfile,
  decideKnowledgeRuleScope,
  EMPTY_KNOWLEDGE_DELIVERY_SESSION,
  initialKnowledgeRuleProfile,
  KNOWLEDGE_ACTION_CHARACTERS,
  knowledgeRuleBlock,
  knowledgeRuleProfile,
  knowledgeRuleScopeDue,
  knowledgeRuleScopeInputsDigest,
  knowledgeRuleScopeStale,
  ownerStatedKnowledgeRuleProfile,
  parseKnowledgeRuleProfile,
  parseKnowledgeRuleScopeCheckResponse,
  parseKnowledgeRuleScopeResponse,
  selectKnowledgeDelivery,
  serializeKnowledgeRuleProfile,
  sha256,
  withStoredKnowledgeRuleProfile,
  type KnowledgeRuleProfile,
  type KnowledgeRuleScopeProposal,
  type StoredKnowledgeRuleProfile,
} from "../src/index.js";

const FRONTMATTER =
  "---\nlervo:\n  durableInstruction:\n    schemaVersion: 1\n    ruleId: x\n    authority: explicit_user\n    classification:\n      - repository-scope\n---\n\n";

function rule(id: string, body: string, title = `Rule ${id}`): KnowledgeRuleProfile {
  const ruleId = `rule_${id.padEnd(24, "0")}`;
  return knowledgeRuleProfile(ruleId, `${FRONTMATTER}# ${title}\n\n${body}\n`, sha256(id))!;
}

const ade = rule(
  "ade",
  "Hold every Lervo ADE surface to one craft standard. Write these as rules in the ADE design system.",
  "Hold every ADE surface to one craft standard",
);
const tracked = [
  "apps/ade/src/app.tsx",
  "apps/ade/test/app.test.tsx",
  "apps/cli/src/bin.ts",
  "docs/specifications/execution/product-surfaces/ade-design-system.md",
];
const narrower: KnowledgeRuleScopeProposal = {
  reach: "narrower",
  paths: [{ glob: "apps/ade/**", quote: "every Lervo ADE surface" }],
  actions: [],
  documents: [
    {
      path: "docs/specifications/execution/product-surfaces/ade-design-system.md",
      quote: "the ADE design system",
    },
  ],
  confidence: "high",
};
const agree = { verdict: "agree" as const, reasonIds: [] };
const decide = (
  proposal: KnowledgeRuleScopeProposal,
  check: Parameters<typeof decideKnowledgeRuleScope>[0]["check"] = agree,
) =>
  decideKnowledgeRuleScope({
    ruleText:
      "# Hold every ADE surface\n\nHold every Lervo ADE surface to one craft standard. Write these as rules in the ADE design system.",
    proposal,
    check,
    trackedPaths: tracked,
    documentPaths: ["docs/specifications/execution/product-surfaces/ade-design-system.md"],
  });

describe("deriving a rule's scope (rule lifecycle, Deriving scope)", () => {
  it("accepts a grounded proposal the check agrees with", () => {
    expect(decide(narrower)).toEqual({
      outcome: "derived",
      scope: { paths: ["apps/ade/**"], roles: [], phases: [], actions: [] },
      documents: ["docs/specifications/execution/product-surfaces/ade-design-system.md"],
      grounds: [
        { target: "apps/ade/**", quote: "every Lervo ADE surface" },
        {
          target: "docs/specifications/execution/product-surfaces/ade-design-system.md",
          quote: "the ADE design system",
        },
      ],
    });
  });

  it("is unsure, with each reason, when anything is not grounded", () => {
    const unsure = (proposal: Partial<KnowledgeRuleScopeProposal>, check = agree) =>
      decide({ ...narrower, ...proposal }, check);
    expect(unsure({ confidence: "medium" })).toEqual({
      outcome: "unsure",
      reasonIds: ["low_confidence"],
    });
    expect(
      unsure({ paths: [{ glob: "apps/ade/**", quote: "words the owner never said" }] }),
    ).toMatchObject({ reasonIds: ["quote_not_in_rule"] });
    expect(
      unsure({ paths: [{ glob: "apps/web/**", quote: "every Lervo ADE surface" }] }),
    ).toMatchObject({ reasonIds: ["path_matches_nothing"] });
    expect(unsure({ paths: [{ glob: "**", quote: "every Lervo ADE surface" }] })).toMatchObject({
      reasonIds: ["path_covers_everything"],
    });
    expect(
      unsure({ paths: [{ glob: "../ade/**", quote: "every Lervo ADE surface" }] }),
    ).toMatchObject({ reasonIds: ["path_unsafe"] });
    expect(
      unsure({ documents: [{ path: "docs/ade-design.md", quote: "the ADE design system" }] }),
    ).toMatchObject({ reasonIds: ["document_missing"] });
    // A tracked file the map did not offer as a document is not one (review of #1060, N1).
    expect(
      unsure({ documents: [{ path: "apps/cli/src/bin.ts", quote: "the ADE design system" }] }),
    ).toMatchObject({ reasonIds: ["document_missing"] });
    expect(unsure({ reach: "repository" })).toMatchObject({ reasonIds: ["response_inconsistent"] });
    expect(
      unsure({ actions: [{ action: "commit", quote: "every Lervo ADE surface" }] }),
    ).toMatchObject({ reasonIds: ["response_inconsistent"] });
    expect(
      unsure({}, { verdict: "disagree", reasonIds: ["misses_governed_work"] } as never),
    ).toEqual({
      outcome: "unsure",
      reasonIds: ["check_disagreed", "check_misses_governed_work"],
    });
    expect(decide(narrower, null)).toEqual({ outcome: "unsure", reasonIds: ["check_unavailable"] });
  });

  it("keeps the scope without the documents when the check disputes only the documents", () => {
    expect(decide(narrower, { verdict: "disagree", reasonIds: ["document_not_named"] })).toEqual({
      outcome: "derived",
      scope: { paths: ["apps/ade/**"], roles: [], phases: [], actions: [] },
      documents: [],
      grounds: [{ target: "apps/ade/**", quote: "every Lervo ADE surface" }],
    });
  });

  it("keeps a repository-wide rule without a check when it names no documents", () => {
    const repository = { ...narrower, reach: "repository" as const, paths: [], documents: [] };
    expect(decide(repository, null)).toMatchObject({
      outcome: "derived",
      scope: { paths: [], actions: [] },
      documents: [],
    });
  });

  it("reads only responses that keep the contract", () => {
    expect(
      parseKnowledgeRuleScopeResponse({ schemaVersion: 1, ...narrower, extra: undefined }),
    ).toEqual(narrower);
    expect(() =>
      parseKnowledgeRuleScopeResponse({ ...narrower, schemaVersion: 1, confidence: "sure" }),
    ).toThrow(TypeError);
    expect(() =>
      parseKnowledgeRuleScopeResponse({
        ...narrower,
        schemaVersion: 1,
        actions: [{ action: "edit", quote: "x" }],
      }),
    ).toThrow(TypeError);
    expect(parseKnowledgeRuleScopeCheckResponse({ schemaVersion: 1, ...agree })).toEqual(agree);
    expect(() =>
      parseKnowledgeRuleScopeCheckResponse({
        schemaVersion: 1,
        verdict: "agree",
        reasonIds: ["should_be_repository"],
      }),
    ).toThrow(TypeError);
    expect(() =>
      parseKnowledgeRuleScopeCheckResponse({
        schemaVersion: 1,
        verdict: "disagree",
        reasonIds: [],
      }),
    ).toThrow(TypeError);
  });
});

describe("when a rule's scope is derived, and what it keeps", () => {
  const now = new Date("2026-12-04T00:00:00.000Z");
  const derived = (outcome: "derived" | "unsure" | "withdrawn", reasonIds: string[] = []) =>
    ({
      ...initialKnowledgeRuleProfile(ade),
      scope: { paths: ["apps/ade/**"], roles: [], phases: [], actions: [] },
      documents: ["docs/specifications/execution/product-surfaces/ade-design-system.md"],
      scopeDerivation: {
        basedOn: ade.contentHash,
        outcome,
        reasonIds,
        grounds: [],
        evidenceRefs: [],
        by: "lervo",
        decidedAt: now.toISOString(),
      },
    }) satisfies StoredKnowledgeRuleProfile;

  it("derives a rule once per text, and says how an unsure one is retried", () => {
    const due = (profile: StoredKnowledgeRuleProfile) =>
      knowledgeRuleScopeDue(ade, profile, tracked);
    expect(due(initialKnowledgeRuleProfile(ade))).toBe("derive");
    expect(due(derived("derived"))).toBeNull();
    expect(due(derived("withdrawn"))).toBeNull();
    // A judgment waits for new inputs; only a call that failed in passing is tried on a timer.
    expect(due(derived("unsure", ["check_disagreed", "check_misses_governed_work"]))).toBe(
      "retry_on_inputs",
    );
    expect(due(derived("unsure", ["low_confidence"]))).toBe("retry_on_inputs");
    expect(due(derived("unsure", ["check_unavailable"]))).toBe("retry_transient");
    expect(due(derived("unsure", ["scope_paths_gone"]))).toBe("derive");
    // A rule that states its own scope is the owner's to scope.
    const stated = knowledgeRuleProfile(
      ade.ruleId,
      `---\npaths: [apps/cli/**]\n---\n\n# Keep the CLI small\n\nSplit it.\n`,
      "sha256:stated",
    )!;
    expect(knowledgeRuleScopeDue(stated, initialKnowledgeRuleProfile(stated), tracked)).toBeNull();
  });

  it("finds a derived scope whose files are gone (Bora's review of #1060, B1)", () => {
    const moved = ["apps/studio/src/app.tsx", "apps/cli/src/bin.ts", tracked[3]!];
    expect(knowledgeRuleScopeDue(ade, derived("derived"), moved)).toBe("stale");
    expect(knowledgeRuleScopeStale(derived("derived"), moved)).toBe(true);
    // A named document that left the repository makes the scope stale too.
    const undocumented = tracked.filter((path) => !path.endsWith("ade-design-system.md"));
    expect(knowledgeRuleScopeStale(derived("derived"), undocumented)).toBe(true);
    expect(knowledgeRuleScopeStale(derived("derived"), tracked)).toBe(false);
  });

  it("changes the inputs digest with the rule text or the map, and only then", () => {
    const map = { areas: [], documents: [{ path: "docs/a.md", title: "A" }] };
    const digest = knowledgeRuleScopeInputsDigest({ ruleContentHash: ade.contentHash, map });
    expect(knowledgeRuleScopeInputsDigest({ ruleContentHash: ade.contentHash, map })).toBe(digest);
    expect(
      knowledgeRuleScopeInputsDigest({
        ruleContentHash: ade.contentHash,
        map: { ...map, documents: [{ path: "docs/b.md", title: "B" }] },
      }),
    ).not.toBe(digest);
    expect(knowledgeRuleScopeInputsDigest({ ruleContentHash: sha256("x"), map })).not.toBe(digest);
  });

  it("drops a derivation when the text changes, and keeps it when the owner restates the text", () => {
    const changed = { ...ade, contentHash: sha256("new"), text: `${ade.text}More.\n` };
    const current = currentKnowledgeRuleProfile(changed, derived("derived"));
    expect(current.scope.paths).toEqual([]);
    expect(current).not.toHaveProperty("scopeDerivation");
    expect(current).not.toHaveProperty("documents");
    expect(knowledgeRuleScopeDue(changed, current, tracked)).toBe("derive");
    const restated = ownerStatedKnowledgeRuleProfile(ade, derived("derived")).profile;
    expect(restated.scope.paths).toEqual(["apps/ade/**"]);
    expect(restated.scopeDerivation?.outcome).toBe("derived");
  });

  it("round-trips a profile with its derivation, and refuses a malformed one", () => {
    const profile = derived("derived");
    expect(parseKnowledgeRuleProfile(serializeKnowledgeRuleProfile(profile))).toEqual(profile);
    const broken = {
      ...profile,
      scopeDerivation: { ...profile.scopeDerivation, outcome: "maybe" },
    };
    expect(parseKnowledgeRuleProfile(new TextEncoder().encode(JSON.stringify(broken)))).toBeNull();
    expect(withStoredKnowledgeRuleProfile(ade, profile).documents).toEqual(profile.documents);
  });
});

describe("delivering a derived rule (delivery, What is delivered)", () => {
  it("shows the rule without its frontmatter, then the documents it names", () => {
    const block = knowledgeRuleBlock({ ...ade, documents: ["docs/a.md", "docs/b.md"] });
    expect(block).toBe(
      `Owner rule ${ade.ruleId}:\n# Hold every ADE surface to one craft standard\n\nHold every Lervo ADE surface to one craft standard. Write these as rules in the ADE design system.\nDocuments it names: docs/a.md · docs/b.md`,
    );
    expect(block).not.toContain("durableInstruction");
  });

  it("brings a long path rule in full first, beside many rules for every action", () => {
    // The ADE craft rule is 1,067 characters; 20 repository-wide rules wait beside it.
    const craft = {
      ...rule("craft", `${"Floating surfaces are glass. ".repeat(36)}`.trim()),
      scope: { paths: ["apps/ade/**"], roles: [], phases: [], actions: [] },
    };
    const others = Array.from({ length: 20 }, (_, index) =>
      rule(`all${index}`, "Agents mention each other directly. ".repeat(10).trim()),
    );
    const selection = selectKnowledgeDelivery({
      header: "Lervo knowledge v3 (sha256:abc)",
      rules: [...others, craft],
      trigger: { kind: "read", paths: ["apps/ade/src/app.tsx"] },
      actor: { role: null, phase: null },
      session: EMPTY_KNOWLEDGE_DELIVERY_SESSION,
      characterLimit: KNOWLEDGE_ACTION_CHARACTERS,
    });
    expect(selection.loadedRuleIds[0]).toBe(craft.ruleId);
    // ADR-0719: the rules for every action follow in full in their own room, never cutting the
    // path rule's budget; the ones that do not fit are deferred, never left out.
    expect(selection.omittedRules).toEqual([]);
    expect(selection.loadedRuleIds.length + selection.deferredRuleIds.length).toBe(21);
    expect(selection.text.length).toBeLessThanOrEqual(2 * KNOWLEDGE_ACTION_CHARACTERS);
    // Elsewhere the path rule stays out of the way.
    const elsewhere = selectKnowledgeDelivery({
      header: "Lervo knowledge v3 (sha256:abc)",
      rules: [...others, craft],
      trigger: { kind: "read", paths: ["apps/cli/src/bin.ts"] },
      actor: { role: null, phase: null },
      session: EMPTY_KNOWLEDGE_DELIVERY_SESSION,
      characterLimit: KNOWLEDGE_ACTION_CHARACTERS,
    });
    expect(elsewhere.selectedRuleIds).not.toContain(craft.ruleId);
  });
});

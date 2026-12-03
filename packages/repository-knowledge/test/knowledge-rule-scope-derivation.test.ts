import { describe, expect, it } from "vitest";

import {
  currentKnowledgeRuleProfile,
  decideKnowledgeRuleScope,
  EMPTY_KNOWLEDGE_DELIVERY_SESSION,
  initialKnowledgeRuleProfile,
  KNOWLEDGE_ACTION_CHARACTERS,
  KNOWLEDGE_RULE_UNSURE_RETRY_MS,
  knowledgeRuleBlock,
  knowledgeRuleProfile,
  knowledgeRuleScopeDue,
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
  const derived = (outcome: "derived" | "unsure" | "withdrawn", decidedAt = now.toISOString()) =>
    ({
      ...initialKnowledgeRuleProfile(ade),
      scope: { paths: ["apps/ade/**"], roles: [], phases: [], actions: [] },
      documents: ["docs/specifications/execution/product-surfaces/ade-design-system.md"],
      scopeDerivation: {
        basedOn: ade.contentHash,
        outcome,
        reasonIds: [],
        grounds: [],
        evidenceRefs: [],
        by: "lervo",
        decidedAt,
      },
    }) satisfies StoredKnowledgeRuleProfile;

  it("derives a rule once per text, and an unsure one again after a week", () => {
    expect(knowledgeRuleScopeDue(ade, initialKnowledgeRuleProfile(ade), now)).toBe(true);
    expect(knowledgeRuleScopeDue(ade, derived("derived"), now)).toBe(false);
    expect(knowledgeRuleScopeDue(ade, derived("withdrawn"), now)).toBe(false);
    expect(knowledgeRuleScopeDue(ade, derived("unsure"), now)).toBe(false);
    const later = new Date(now.getTime() + KNOWLEDGE_RULE_UNSURE_RETRY_MS);
    expect(knowledgeRuleScopeDue(ade, derived("unsure"), later)).toBe(true);
    // A rule that states its own scope is the owner's to scope.
    const stated = knowledgeRuleProfile(
      ade.ruleId,
      `---\npaths: [apps/cli/**]\n---\n\n# Keep the CLI small\n\nSplit it.\n`,
      "sha256:stated",
    )!;
    expect(knowledgeRuleScopeDue(stated, initialKnowledgeRuleProfile(stated), now)).toBe(false);
  });

  it("drops a derivation when the text changes, and keeps it when the owner restates the text", () => {
    const changed = { ...ade, contentHash: sha256("new"), text: `${ade.text}More.\n` };
    const current = currentKnowledgeRuleProfile(changed, derived("derived"));
    expect(current.scope.paths).toEqual([]);
    expect(current).not.toHaveProperty("scopeDerivation");
    expect(current).not.toHaveProperty("documents");
    expect(knowledgeRuleScopeDue(changed, current, now)).toBe(true);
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
    expect(selection.text.length).toBeLessThanOrEqual(KNOWLEDGE_ACTION_CHARACTERS);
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

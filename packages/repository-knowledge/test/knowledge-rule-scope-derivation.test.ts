import { describe, expect, it } from "vitest";

import {
  currentKnowledgeRuleProfile,
  decideKnowledgeRuleScope,
  EMPTY_KNOWLEDGE_DELIVERY_SESSION,
  initialKnowledgeRuleProfile,
  KNOWLEDGE_ACTION_CHARACTERS,
  knowledgeRuleBlock,
  knowledgeRuleDeliveredText,
  knowledgeRuleEveryReply,
  knowledgeRuleProfile,
  knowledgeRuleScopeCheckInstruction,
  knowledgeRuleScopeDue,
  knowledgeRuleScopeInputsDigest,
  knowledgeRuleScopeInstruction,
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
  type KnowledgeRuleScopeCheck,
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
  language: null,
  confidence: "high",
  probes: [],
};
const agree = { verdict: "agree" as const, reasonIds: [], missedPaths: [] };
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
      reach: "narrower",
      language: null,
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
    expect(unsure({ reach: "every_reply" })).toMatchObject({
      reasonIds: ["response_inconsistent"],
    });
    expect(unsure({ language: { tag: "ko", quote: "every Lervo ADE surface" } })).toMatchObject({
      reasonIds: ["response_inconsistent"],
    });
    expect(
      unsure({ actions: [{ action: "commit", quote: "every Lervo ADE surface" }] }),
    ).toMatchObject({ reasonIds: ["response_inconsistent"] });
    expect(
      unsure({}, {
        verdict: "disagree",
        reasonIds: ["misses_governed_work"],
        missedPaths: [],
      } as never),
    ).toEqual({
      outcome: "unsure",
      reasonIds: ["check_disagreed", "check_misses_governed_work"],
    });
    expect(decide(narrower, null)).toEqual({ outcome: "unsure", reasonIds: ["check_unavailable"] });
  });

  it("keeps the scope without the documents when the check disputes only the documents", () => {
    expect(
      decide(narrower, { verdict: "disagree", reasonIds: ["document_not_named"], missedPaths: [] }),
    ).toEqual({
      outcome: "derived",
      reach: "narrower",
      language: null,
      scope: { paths: ["apps/ade/**"], roles: [], phases: [], actions: [] },
      documents: [],
      grounds: [{ target: "apps/ade/**", quote: "every Lervo ADE surface" }],
    });
  });

  it("completes a scope with the paths the check names as missed (ADR-0891)", () => {
    const misses = (
      glob: string,
      quote = "every Lervo ADE surface",
      reasonIds: KnowledgeRuleScopeCheck["reasonIds"] = ["misses_governed_work"],
    ) =>
      decide(narrower, {
        verdict: "disagree",
        reasonIds,
        missedPaths: [{ glob, quote }],
      });
    expect(misses("apps/cli/**")).toMatchObject({
      outcome: "derived",
      scope: { paths: ["apps/ade/**", "apps/cli/**"], actions: [] },
      grounds: expect.arrayContaining([
        { target: "apps/cli/**", quote: "every Lervo ADE surface" },
      ]) as unknown,
    });
    expect(
      misses("apps/cli/**", undefined, ["misses_governed_work", "document_not_named"]),
    ).toMatchObject({
      outcome: "derived",
      scope: { paths: ["apps/ade/**", "apps/cli/**"] },
      documents: [],
    });
    // A named path passes the proposal's own tests, and no other dispute is settled by it.
    const refused = {
      outcome: "unsure",
      reasonIds: ["check_disagreed", "check_misses_governed_work"],
    };
    expect(misses("apps/web/**")).toEqual(refused);
    expect(misses("../cli/**")).toEqual(refused);
    expect(misses("**")).toEqual(refused);
    expect(misses("apps/cli/**", "words the owner never said")).toEqual(refused);
    expect(
      misses("apps/cli/**", undefined, ["misses_governed_work", "includes_ungoverned_work"]),
    ).toEqual({
      outcome: "unsure",
      reasonIds: [
        "check_disagreed",
        "check_misses_governed_work",
        "check_includes_ungoverned_work",
      ],
    });
    // A scope of actions takes no paths.
    expect(
      decide(
        {
          ...narrower,
          paths: [],
          actions: [{ action: "commit", quote: "every Lervo ADE surface" }],
        },
        {
          verdict: "disagree",
          reasonIds: ["misses_governed_work"],
          missedPaths: [{ glob: "apps/cli/**", quote: "every Lervo ADE surface" }],
        },
      ),
    ).toEqual(refused);
  });

  it("places a rule in every_reply, and the language it fixes, only with an agreeing check (ADR-0729)", () => {
    const language = rule(
      "language",
      "All language in the conversation is Korean, without exception.",
      "Conversation language is Korean",
    );
    const everyReply: KnowledgeRuleScopeProposal = {
      reach: "every_reply",
      paths: [],
      actions: [],
      documents: [],
      language: { tag: "ko", quote: "All language in the conversation is Korean" },
      confidence: "high",
      probes: [],
    };
    const judge = (
      check: Parameters<typeof decideKnowledgeRuleScope>[0]["check"],
      proposal = everyReply,
    ) =>
      decideKnowledgeRuleScope({
        ruleText: knowledgeRuleDeliveredText(language.text),
        proposal,
        check,
        trackedPaths: tracked,
        documentPaths: [],
      });
    expect(judge(agree)).toEqual({
      outcome: "derived",
      reach: "every_reply",
      language: { tag: "ko", quote: "All language in the conversation is Korean" },
      scope: { paths: [], roles: [], phases: [], actions: [] },
      documents: [],
      grounds: [{ target: "language:ko", quote: "All language in the conversation is Korean" }],
    });
    // Neither the reach nor the language holds without the check.
    expect(judge(null)).toEqual({ outcome: "unsure", reasonIds: ["check_unavailable"] });
    expect(
      judge({ verdict: "disagree", reasonIds: ["should_be_narrower"], missedPaths: [] }),
    ).toEqual({
      outcome: "unsure",
      reasonIds: ["check_disagreed", "check_should_be_narrower"],
    });
    // A disputed language leaves the reach and leaves the language unjudged.
    expect(
      judge({ verdict: "disagree", reasonIds: ["language_wrong"], missedPaths: [] }),
    ).toMatchObject({
      outcome: "derived",
      reach: "every_reply",
      language: null,
      grounds: [],
    });
    expect(
      judge(agree, { ...everyReply, language: { tag: "ko", quote: "Korean, always" } }),
    ).toMatchObject({ reasonIds: ["quote_not_in_rule"] });
  });

  it("names the actions of conversation work in a narrower scope (ADR-0729)", () => {
    const review = rule("review", "Record reviews only in Lervo work records.", "Reviews");
    expect(
      decideKnowledgeRuleScope({
        ruleText: knowledgeRuleDeliveredText(review.text),
        proposal: {
          reach: "narrower",
          paths: [],
          actions: [
            { action: "review", quote: "Record reviews" },
            { action: "pull_request", quote: "Record reviews" },
          ],
          documents: [],
          language: null,
          confidence: "high",
          probes: [],
        },
        check: agree,
        trackedPaths: tracked,
        documentPaths: [],
      }),
    ).toMatchObject({
      outcome: "derived",
      reach: "narrower",
      scope: { paths: [], actions: ["pull_request", "review"] },
    });
  });

  it("tells the check what the proposal was told to give, so it refuses no scope for obeying", () => {
    // Without these, the check refused interface rules for a document that specifies them and for
    // naming no commit (ADR-0891).
    expect(knowledgeRuleScopeInstruction).toContain("and the documents that specify it");
    expect(knowledgeRuleScopeInstruction).toContain("Never list both paths and actions.");
    expect(knowledgeRuleScopeCheckInstruction).toContain(
      "A scope holds paths or actions, never both, so a scope of paths is not missing an act",
    );
    expect(knowledgeRuleScopeCheckInstruction).toContain(
      "Its paths rightly include the tests of the governed work and the documents that specify it",
    );
  });

  it("tells both sessions the map leaves out documents only, now that it lists tests (ADR-0946)", () => {
    for (const instruction of [knowledgeRuleScopeInstruction, knowledgeRuleScopeCheckInstruction]) {
      expect(instruction).toContain(
        "leaving out the documents repositoryMap.documents lists with their titles",
      );
    }
  });

  it("has both sessions keep an area in doubt, and leave out only what the rule excludes", () => {
    // Told to settle doubt by leaving the area out, both agreed on scopes without the CLI for rules
    // about the whole interface (ADR-0891).
    expect(knowledgeRuleScopeInstruction).toContain(
      "include that area whole and keep confidence high",
    );
    expect(knowledgeRuleScopeInstruction).toContain("never because you doubt it");
    expect(knowledgeRuleScopeCheckInstruction).toContain("its absence misses governed work");
    // Read as one, a rule's narrow clause took out an area its other clauses govern.
    expect(knowledgeRuleScopeInstruction).toContain("judge each clause on its own");
    const general = knowledgeRuleScopeInstruction
      .split("\n")
      .find((line) => line.includes("in general words governs it in every area that does it"));
    expect(general).toBeDefined();
    expect(knowledgeRuleScopeCheckInstruction.split("\n")).toContain(general);
  });

  it("has the check read the map and the actions as the proposal does", () => {
    // A check without the actions' meanings disputed `edit` for a rule that constrains any change.
    const lines = (instruction: string) => instruction.split("\n");
    const shared = lines(knowledgeRuleScopeInstruction).filter((line) =>
      lines(knowledgeRuleScopeCheckInstruction).includes(line),
    );
    expect(shared.some((line) => line.startsWith("repositoryMap.areas "))).toBe(true);
    const actions = lines(knowledgeRuleScopeCheckInstruction).find((line) =>
      line.startsWith("The actions are: "),
    );
    expect(actions).toBeDefined();
    expect(knowledgeRuleScopeInstruction).toContain(actions);
    // Both sessions read where a rule narrowed to edit arrives, as delivery brings it, so neither
    // takes edit for the other acts (review of #1290), and a read never brings it (ADR-0856).
    expect(actions).toContain(
      "edit reaches the agent at each write, but never at a read, at the session's start, or at commit, push, merge, claim, pull_request, review, release, or assign",
    );
    // A decision about an act is handed over at assign, so a rule about it governs assign too.
    expect(actions).toContain(
      "A rule that governs whether, when, or how often an act happens also governs assign",
    );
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
        actions: [{ action: "deploy", quote: "x" }],
      }),
    ).toThrow(TypeError);
    expect(() =>
      parseKnowledgeRuleScopeResponse({ ...narrower, schemaVersion: 1, reach: "repository" }),
    ).toThrow(TypeError);
    expect(() =>
      parseKnowledgeRuleScopeResponse({
        ...narrower,
        schemaVersion: 1,
        language: { tag: "Korean", quote: "x" },
      }),
    ).toThrow(TypeError);
    expect(() => {
      const { language: _language, ...withoutLanguage } = narrower;
      return parseKnowledgeRuleScopeResponse({ ...withoutLanguage, schemaVersion: 1 });
    }).toThrow(TypeError);
    expect(parseKnowledgeRuleScopeCheckResponse({ schemaVersion: 1, ...agree })).toEqual(agree);
    expect(() =>
      parseKnowledgeRuleScopeCheckResponse({
        schemaVersion: 1,
        verdict: "agree",
        reasonIds: ["should_be_every_reply"],
        missedPaths: [],
      }),
    ).toThrow(TypeError);
    expect(() =>
      parseKnowledgeRuleScopeCheckResponse({
        schemaVersion: 1,
        verdict: "disagree",
        reasonIds: [],
        missedPaths: [],
      }),
    ).toThrow(TypeError);
    const missed = {
      schemaVersion: 1,
      verdict: "disagree",
      reasonIds: ["misses_governed_work"],
      missedPaths: [{ glob: "apps/cli/**", quote: "every Lervo ADE surface" }],
    };
    expect(parseKnowledgeRuleScopeCheckResponse(missed).missedPaths).toEqual(missed.missedPaths);
    expect(() =>
      parseKnowledgeRuleScopeCheckResponse({ ...missed, reasonIds: ["document_not_named"] }),
    ).toThrow(TypeError);
    expect(() =>
      parseKnowledgeRuleScopeCheckResponse({ ...missed, missedPaths: undefined }),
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
        mapScheme: 2,
        grounds: [],
        evidenceRefs: [],
        by: "lervo",
        decidedAt: now.toISOString(),
      },
    }) satisfies StoredKnowledgeRuleProfile;

  it("reads who answered a derivation, a value not told, and a decision that recorded neither", () => {
    const read = (answeredBy: unknown) =>
      parseKnowledgeRuleProfile(
        new TextEncoder().encode(
          JSON.stringify({
            ...derived("derived"),
            scopeDerivation: { ...derived("derived").scopeDerivation, answeredBy },
          }),
        ),
      );
    const told = { stage: "derive", provider: "claude", models: ["m"], cliVersion: "2.1.0" };
    const unknown = { stage: "check", provider: null, models: [], cliVersion: null };
    expect(read([told, unknown])?.scopeDerivation?.answeredBy).toEqual([told, unknown]);
    // A decision made before this was recorded still reads, and gains nothing by being read.
    expect(read(undefined)).toEqual(derived("derived"));
    for (const malformed of [
      told,
      [{ ...told, stage: "guess" }],
      [{ ...told, models: "m" }],
      [{ ...told, cliVersion: undefined }],
      [{ ...told, provider: 1 }],
    ])
      expect(read(malformed)).toBeNull();
  });

  it("derives a rule once per text, and says how an unsure one is retried", () => {
    const due = (profile: StoredKnowledgeRuleProfile) =>
      knowledgeRuleScopeDue(ade, profile, tracked);
    expect(due(initialKnowledgeRuleProfile(ade))).toBe("derive");
    const decided = derived("derived");
    expect(
      due({ ...decided, scopeDerivation: { ...decided.scopeDerivation, probeScheme: 2 } }),
    ).toBeNull();
    // Nothing was searched, so what the paths leave out is unknown: a retry, not due at once.
    expect(
      due({
        ...decided,
        scopeDerivation: {
          ...decided.scopeDerivation,
          probeScheme: 2,
          leftOutUnsearched: true,
        },
      }),
    ).toBe("retry_unsearched");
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

  it("derives an unsure decision made on a map of area names only at once (ADR-0729)", () => {
    const due = (profile: StoredKnowledgeRuleProfile) =>
      knowledgeRuleScopeDue(ade, profile, tracked);
    const onNamesOnly = (profile: StoredKnowledgeRuleProfile): StoredKnowledgeRuleProfile => {
      const { mapScheme: _namesOnly, ...derivation } = profile.scopeDerivation!;
      return { ...profile, scopeDerivation: derivation };
    };
    // The map now shows where work lives, so the judgment is new and skips the retry wait.
    expect(due(onNamesOnly(derived("unsure", ["low_confidence"])))).toBe("map_scheme");
    expect(
      due(onNamesOnly(derived("unsure", ["check_disagreed", "check_misses_governed_work"]))),
    ).toBe("map_scheme");
    expect(due(onNamesOnly(derived("unsure", ["scope_paths_gone"])))).toBe("derive");
    // A derived scope is not due for its map; what makes it due is named by its own reason.
    expect(due(onNamesOnly(derived("derived")))).toBe("probe_scheme");
    // Once decided on the new map, a judgment waits for new inputs again.
    expect(due(derived("unsure", ["low_confidence"]))).toBe("retry_on_inputs");
  });

  it("derives a decision made under the old reach at once, unless it left a narrower scope (ADR-0729)", () => {
    const due = (profile: StoredKnowledgeRuleProfile) =>
      knowledgeRuleScopeDue(ade, profile, tracked);
    const unscoped = (derivation: Partial<StoredKnowledgeRuleProfile["scopeDerivation"]>) =>
      ({
        ...derived("derived"),
        scope: { paths: [], roles: [], phases: [], actions: [] },
        documents: [],
        scopeDerivation: { ...derived("derived").scopeDerivation, ...derivation },
      }) as StoredKnowledgeRuleProfile;
    // Scheme 1: the old `repository` reach, derived or unsure, is a new judgment now.
    expect(due(unscoped({}))).toBe("reach_scheme");
    expect(due(unscoped({ outcome: "unsure", reasonIds: ["check_disagreed"] }))).toBe(
      "reach_scheme",
    );
    // The 7-day wait of a judgment does not apply: the due reason is not a retry.
    expect(due(unscoped({ outcome: "unsure", reasonIds: ["low_confidence"] }))).toBe(
      "reach_scheme",
    );
    // A narrower decision made earlier is not due for its reach, and a taken-back one stays.
    expect(due(derived("derived"))).toBe("probe_scheme");
    expect(due(unscoped({ outcome: "withdrawn", reasonIds: ["restored"] }))).toBeNull();
    // Scheme 2 is not derived again on that account.
    const placed = unscoped({ reachScheme: 2, reach: "every_reply" });
    expect(due(placed)).toBeNull();
    expect(knowledgeRuleEveryReply(placed)).toBe(true);
    expect(knowledgeRuleEveryReply(unscoped({}))).toBe(false);
    expect(
      due(unscoped({ reachScheme: 2, outcome: "unsure", reasonIds: ["low_confidence"] })),
    ).toBe("retry_on_inputs");
    expect(withStoredKnowledgeRuleProfile(ade, placed).everyReply).toBe(true);
  });

  it("derives a scope that names actions under their old meaning at once, and nothing else (ADR-0856)", () => {
    const due = (profile: StoredKnowledgeRuleProfile) =>
      knowledgeRuleScopeDue(ade, profile, tracked);
    const acting = (derivation: Partial<StoredKnowledgeRuleProfile["scopeDerivation"]>) =>
      ({
        ...derived("derived"),
        scope: { paths: [], roles: [], phases: [], actions: ["release"] },
        documents: [],
        scopeDerivation: { ...derived("derived").scopeDerivation, reachScheme: 2, ...derivation },
      }) as StoredKnowledgeRuleProfile;
    // Before ADR-0856 a release rule never covered the assign where a release is decided.
    expect(due(acting({}))).toBe("action_scheme");
    expect(due(acting({ actionScheme: 2 }))).toBeNull();
    // An unsure decision and a taken-back one keep their decision.
    expect(due(acting({ outcome: "unsure", reasonIds: ["low_confidence"] }))).toBe(
      "retry_on_inputs",
    );
    expect(due(acting({ outcome: "withdrawn", reasonIds: ["restored"] }))).toBeNull();
  });

  it("derives a scope of paths checked without the search again at once, and nothing else (ADR-1010)", () => {
    const due = (profile: StoredKnowledgeRuleProfile, paths = tracked) =>
      knowledgeRuleScopeDue(ade, profile, paths);
    const searched = (profile: StoredKnowledgeRuleProfile) =>
      ({
        ...profile,
        scopeDerivation: { ...profile.scopeDerivation, reachScheme: 2, probeScheme: 2 },
      }) as StoredKnowledgeRuleProfile;
    expect(due(derived("derived"))).toBe("probe_scheme");
    expect(due(searched(derived("derived")))).toBeNull();
    // Files that are gone come first, because the rule then applies everywhere until derived.
    expect(due(derived("derived"), ["apps/cli/src/bin.ts"])).toBe("stale");
    // An action scope leaves out no files, so nothing was there to search.
    const acting = {
      ...derived("derived"),
      scope: { paths: [], roles: [], phases: [], actions: ["commit"] },
      documents: [],
      scopeDerivation: { ...derived("derived").scopeDerivation, reachScheme: 2, actionScheme: 2 },
    } as StoredKnowledgeRuleProfile;
    expect(due(acting)).toBeNull();
    // What the owner took back stays taken back.
    expect(
      due({
        ...derived("derived"),
        scopeDerivation: { ...derived("derived").scopeDerivation!, outcome: "withdrawn" },
      }),
    ).toBeNull();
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

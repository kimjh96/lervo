import { PROJECT_ASSETS_DIRECTORY, PROJECT_PROFILE_PATH } from "@lervo/project";
import { describe, expect, it } from "vitest";

import {
  foldKnowledgeStore,
  KNOWLEDGE_LIFECYCLE_BASELINE_ITEM_ID,
  KNOWLEDGE_STORE_MIGRATION_BATCH,
  knowledgeFrozenListEntries,
  knowledgeFrozenListPaths,
  knowledgeInboundLinks,
  knowledgeSkillItemId,
  knowledgeStoreMigrationAliases,
  knowledgeStoreMigrationBatches,
  knowledgeStoreMigrationCycle,
  knowledgeStoreMigrationDecision,
  knowledgeStoreMigrationItemId,
  knowledgeStoreMigrationPlan,
  knowledgeStoreMigrationPlanBytes,
  parseKnowledgeStoreMigrationPlan,
  repositoryPolicyKnowledgeAuthority,
  rewriteKnowledgeLinks,
  sha256,
  checkKnowledgeStoreMigration,
  withKnowledgeFrozenList,
  withKnowledgeFrozenListHash,
  withPolicyKnowledgeAuthority,
  type KnowledgeStoreMigrationPlanBody,
} from "../src/index.js";

const ruleId = `rule_${"a".repeat(24)}`;

function body(
  overrides: Partial<KnowledgeStoreMigrationPlanBody> = {},
): KnowledgeStoreMigrationPlanBody {
  return {
    schemaVersion: 1,
    projectId: "prj_migration",
    repositoryId: "prj_migration",
    baseBranch: "main",
    baseRevision: "a".repeat(40),
    items: [
      {
        itemId: ruleId,
        kind: "owner_rule",
        path: `docs/instructions/generated/${ruleId}.md`,
        contentHash: sha256("rule"),
        byteCount: 4,
        title: "Rule",
        from: { source: "base_tree" },
        companions: [],
      },
    ],
    history: [],
    inboundLinks: [
      {
        document: "docs/guide.md",
        target: `instructions/generated/${ruleId}.md`,
        targetPath: `docs/instructions/generated/${ruleId}.md`,
        itemId: ruleId,
      },
    ],
    publicationPullRequests: [],
    pendingCandidateIds: [],
    ...overrides,
  };
}

describe("knowledge store migration inventory", () => {
  it("gives every listed root its decision and fails an unlisted knowledge root", () => {
    expect(knowledgeStoreMigrationDecision(`docs/instructions/generated/${ruleId}.md`)).toEqual({
      decision: "moves",
      root: "docs/instructions/generated/",
      kind: "owner_rule",
    });
    expect(
      knowledgeStoreMigrationDecision(".lervo/knowledge/document-normalizations/ab/x.yaml"),
    ).toMatchObject({ decision: "moves", kind: "normalization_result" });
    expect(
      knowledgeStoreMigrationDecision(".lervo/knowledge/history-acceptance.json"),
    ).toMatchObject({ decision: "moves", kind: "lifecycle_baseline" });
    expect(knowledgeStoreMigrationDecision("docs/knowledge/x.md")).toMatchObject({
      decision: "moves_where_generated",
      kind: "catalog_entry",
    });
    // A skill in a repository is a person's; the move leaves it alone (ADR-1144).
    expect(knowledgeStoreMigrationDecision(".agents/skills/x/SKILL.md")).toBeNull();
    expect(knowledgeStoreMigrationDecision(".claude/skills/x")).toBeNull();
    expect(knowledgeStoreMigrationDecision(".lervo/knowledge/policy.yaml")).toEqual({
      decision: "stays",
      root: ".lervo/knowledge/policy.yaml",
    });
    expect(knowledgeStoreMigrationDecision(".lervo/roles/reviewer.json")).toMatchObject({
      decision: "stays",
    });
    // Compiler claims and relations move as their own kinds (pli_cd614736).
    expect(knowledgeStoreMigrationDecision(".lervo/knowledge/claims/c.json")).toEqual({
      decision: "moves",
      root: ".lervo/knowledge/claims/",
      kind: "claim",
    });
    expect(knowledgeStoreMigrationDecision(".lervo/knowledge/relations/r.json")).toMatchObject({
      decision: "moves",
      kind: "relation",
    });
    // Roots flemo, shiflo, and plen track (2026-12-04); each stays, so their plans are not blocked.
    for (const path of [
      ".lervo/capabilities/packages/flemo@1.0.0/SKILL.md",
      ".lervo/capabilities.lock",
      ".lervo/knowledge/convergence-asset-dispositions.json",
      ".lervo/knowledge/convergence-delegation.json",
      ".lervo/knowledge/layout-reverts.json",
    ])
      expect(knowledgeStoreMigrationDecision(path)).toMatchObject({ decision: "stays" });
    // Only `.lervo/knowledge/` holds knowledge, so any other file Lervo keeps in a repository stays,
    // one a later release adds included.
    for (const path of [
      PROJECT_PROFILE_PATH,
      `${PROJECT_ASSETS_DIRECTORY}/mark.png`,
      ".lervo/a-later-release.json",
    ])
      expect(knowledgeStoreMigrationDecision(path)).toEqual({ decision: "stays", root: ".lervo/" });
    expect(knowledgeStoreMigrationDecision(".lervo/knowledge/bundles/c.json")).toEqual({
      decision: "unlisted",
      root: ".lervo/knowledge/bundles/",
    });
    expect(knowledgeStoreMigrationDecision("docs/guide.md")).toBeNull();
  });

  it("keeps rule and skill identities and names other items by their former path", () => {
    expect(
      knowledgeStoreMigrationItemId("owner_rule", `docs/instructions/generated/${ruleId}.md`),
    ).toBe(ruleId);
    expect(
      knowledgeStoreMigrationItemId("owner_rule", "docs/instructions/generated/x.md"),
    ).toBeNull();
    expect(knowledgeStoreMigrationItemId("learned_skill", ".agents/skills/ship-it/SKILL.md")).toBe(
      knowledgeSkillItemId("ship-it"),
    );
    const citation = knowledgeStoreMigrationItemId(
      "citation",
      ".lervo/knowledge/source-lineage/a.json",
    );
    expect(citation).toMatch(/^citation_[a-f0-9]{24}$/u);
    expect(KNOWLEDGE_LIFECYCLE_BASELINE_ITEM_ID).toMatch(/^baseline_[a-f0-9]{24}$/u);
  });
});

describe("knowledge store migration plan", () => {
  it("names the plan by its normalized body and refuses a document whose ID does not match", () => {
    const plan = knowledgeStoreMigrationPlan(body());
    expect(plan.planId).toMatch(/^kmp_[a-f0-9]{24}$/u);
    expect(knowledgeStoreMigrationPlan(body()).planId).toBe(plan.planId);
    expect(parseKnowledgeStoreMigrationPlan(knowledgeStoreMigrationPlanBytes(plan))).toEqual(plan);
    const forged = new TextEncoder().encode(
      JSON.stringify({ ...plan, baseRevision: "b".repeat(40) }),
    );
    expect(() => parseKnowledgeStoreMigrationPlan(forged)).toThrow("does not match its plan ID");
  });

  it("maps each former path and companion to its item, and batches by the version bound", () => {
    const plan = knowledgeStoreMigrationPlan(
      body({
        items: [
          {
            ...body().items[0]!,
            kind: "learned_skill",
            itemId: knowledgeSkillItemId("x"),
            path: ".agents/skills/x/SKILL.md",
            companions: [".claude/skills/x"],
          },
        ],
      }),
    );
    expect(knowledgeStoreMigrationAliases(plan).get(".claude/skills/x")).toBe(
      knowledgeSkillItemId("x"),
    );
    const batches = knowledgeStoreMigrationBatches(
      Array.from({ length: KNOWLEDGE_STORE_MIGRATION_BATCH + 1 }, (_, index) => index),
    );
    expect(batches.map((batch) => batch.length)).toEqual([KNOWLEDGE_STORE_MIGRATION_BATCH, 1]);
  });

  it("verifies authority and the store as the apply left it, through the alias table", () => {
    const plan = knowledgeStoreMigrationPlan(body());
    const ledger = (hashes: (string | null)[], applied: boolean) => ({
      history: new Map([
        [ruleId, hashes.map((contentHash, index) => ({ version: index + 1, contentHash }))],
      ]),
      appliedPlans: new Map(applied ? [["prj_migration", plan.planId]] : []),
    });
    // A rule edited after apply (version 2) is store history, not a failed move.
    expect(
      checkKnowledgeStoreMigration(plan, ledger([sha256("rule"), sha256("edited")], true), 1)
        .checks,
    ).toEqual([
      { checkId: "store_authority", result: "passed" },
      { checkId: "store_bytes", result: "passed" },
      { checkId: "item_count", result: "passed" },
      { checkId: "inbound_links", result: "passed" },
    ]);
    const restoredAuthority = checkKnowledgeStoreMigration(
      plan,
      ledger([sha256("rule")], false),
      1,
    );
    expect(restoredAuthority.checks[0]).toEqual({ checkId: "store_authority", result: "failed" });
    const differing = checkKnowledgeStoreMigration(plan, ledger([sha256("other")], true), 1);
    expect(differing.checks[1]).toEqual({ checkId: "store_bytes", result: "failed" });
    expect(differing.mismatchedItemIds).toEqual([ruleId]);
    const empty = checkKnowledgeStoreMigration(plan, ledger([], true), 1);
    expect(empty.checks.map((check) => check.result)).toEqual([
      "passed",
      "failed",
      "failed",
      "failed",
    ]);
    expect(empty.unresolvedLinks).toEqual([
      { document: "docs/guide.md", target: `instructions/generated/${ruleId}.md` },
    ]);
  });
});

describe("knowledge store migration links", () => {
  const targets = new Map([
    [
      `docs/instructions/generated/${ruleId}.md`,
      { itemId: ruleId, kind: "owner_rule" as const, title: "Keep it short" },
    ],
  ]);

  it("finds relative links to moved files and ignores external, anchor, and escaping ones", () => {
    const content = [
      `[rule](instructions/generated/${ruleId}.md#why)`,
      "[site](https://example.com/docs/instructions/generated/x.md)",
      "[here](#section)",
      "[outside](../../x.md)",
    ].join("\n");
    expect(knowledgeInboundLinks("docs/guide.md", content, (path) => targets.has(path))).toEqual([
      {
        target: `instructions/generated/${ruleId}.md#why`,
        targetPath: `docs/instructions/generated/${ruleId}.md`,
      },
    ]);
  });

  it("rewrites a moved link as its lervo reference with the title and leaves other bytes", () => {
    const content = `See [the rule](instructions/generated/${ruleId}.md) and [site](https://example.com).\n`;
    expect(rewriteKnowledgeLinks("docs/guide.md", content, targets)).toBe(
      `See the rule (\`lervo:owner_rule/${ruleId}\`, "Keep it short") and [site](https://example.com).\n`,
    );
    expect(
      rewriteKnowledgeLinks(
        "docs/guide.md",
        `[Keep it short](instructions/generated/${ruleId}.md)`,
        targets,
      ),
    ).toBe(`Keep it short (\`lervo:owner_rule/${ruleId}\`)`);
  });
});

describe("knowledge store cleanup content", () => {
  it("sets the policy authority by changing one line or adding the section", () => {
    const policy = "schemaVersion: 1\npolicyId: knowledge.default\n";
    const stored = withPolicyKnowledgeAuthority(policy, "store");
    expect(stored).toBe(`${policy}knowledge:\n  authority: store\n`);
    expect(withPolicyKnowledgeAuthority(stored, "repository")).toBe(
      `${policy}knowledge:\n  authority: repository\n`,
    );
    expect(repositoryPolicyKnowledgeAuthority({ knowledge: { authority: "store" } })).toBe("store");
    expect(repositoryPolicyKnowledgeAuthority({})).toBe("repository");
  });

  it("round-trips the frozen-list block", () => {
    const frozen = ["AGENTS.md", "docs/a.md"];
    const ignore = withKnowledgeFrozenList("node_modules/\n", frozen);
    expect(knowledgeFrozenListPaths(ignore)).toEqual(frozen);
    const shrunk = withKnowledgeFrozenList(ignore, ["AGENTS.md"]);
    expect(knowledgeFrozenListPaths(shrunk)).toEqual(["AGENTS.md"]);
    expect(shrunk.startsWith("node_modules/\n")).toBe(true);
    expect(knowledgeFrozenListPaths("node_modules/\n")).toBeNull();
  });

  it("names a path with pattern characters as itself, and reads a line that did not", () => {
    const path = "apps/app/[lang]/page*.tsx";
    const written = withKnowledgeFrozenList("", [path]);
    expect(written).toContain("\n/apps/app/\\[lang\\]/page\\*.tsx\n");
    expect(knowledgeFrozenListPaths(written)).toEqual([path]);
    const unescaped = written.replaceAll("\\", "");
    expect(knowledgeFrozenListPaths(unescaped)).toEqual([path]);
    expect(withKnowledgeFrozenList(unescaped, knowledgeFrozenListPaths(unescaped)!)).toBe(written);
  });

  it("reads schema 1, writes schema 2 hashes, and updates one path's hash in place", () => {
    const schema1 = [
      "node_modules/",
      "# lervo:begin knowledge-format-frozen schema=1",
      "/AGENTS.md",
      "/docs/a.md",
      "# lervo:end knowledge-format-frozen",
      "",
    ].join("\n");
    expect(knowledgeFrozenListEntries(schema1)).toEqual([
      { path: "AGENTS.md", contentHash: null },
      { path: "docs/a.md", contentHash: null },
    ]);
    const hash = sha256("*  not formatted\n");
    // Updating one path keeps every line, upgrades the block to schema 2, and records that hash.
    const updated = withKnowledgeFrozenListHash(schema1, "docs/a.md", hash)!;
    expect(updated).toContain("# lervo:begin knowledge-format-frozen schema=2");
    expect(updated).toContain(`# ${hash}\n/docs/a.md\n`);
    expect(knowledgeFrozenListEntries(updated)).toEqual([
      { path: "AGENTS.md", contentHash: null },
      { path: "docs/a.md", contentHash: hash },
    ]);
    expect(updated.startsWith("node_modules/\n")).toBe(true);
    // A path no block lists has nothing to keep frozen.
    expect(withKnowledgeFrozenListHash(schema1, "docs/b.md", hash)).toBeNull();
    expect(withKnowledgeFrozenListHash("node_modules/\n", "docs/a.md", hash)).toBeNull();
    // A hash line belongs only to the path directly below it.
    const written = withKnowledgeFrozenList("", [{ path: "docs/a.md", contentHash: hash }, "b.md"]);
    expect(knowledgeFrozenListEntries(written)).toEqual([
      { path: "docs/a.md", contentHash: hash },
      { path: "b.md", contentHash: null },
    ]);
  });
});

describe("knowledge store fold of migration records", () => {
  const record = (phase: "planned" | "applied" | "verified" | "restored", planId: string) => ({
    type: "knowledge.migration.recorded" as const,
    payload: {
      repositoryId: "prj_migration",
      planId,
      phase,
      itemCount: 1,
      planDigest: sha256(planId),
      storeVersion: 1,
      occurredAt: "2026-12-01T00:00:00.000Z",
    },
  });

  it("sets store authority from the applied plan and returns it on restore", () => {
    const planId = `kmp_${"1".repeat(24)}`;
    const applied = foldKnowledgeStore([record("planned", planId), record("applied", planId)]);
    expect(applied.authorities.get("prj_migration")).toBe("store");
    expect(applied.appliedPlans.get("prj_migration")).toBe(planId);
    expect(applied.migrations.get(planId)?.phases.map((phase) => phase.phase)).toEqual([
      "planned",
      "applied",
    ]);
    const restored = foldKnowledgeStore([
      record("planned", planId),
      record("applied", planId),
      record("restored", planId),
    ]);
    expect(restored.authorities.get("prj_migration")).toBe("repository");
    expect(restored.appliedPlans.has("prj_migration")).toBe(false);
  });
  it("counts a plan's cycles by its restores", () => {
    const planId = `kmp_${"1".repeat(24)}`;
    const folded = foldKnowledgeStore([
      record("applied", planId),
      record("restored", planId),
      record("applied", planId),
    ]);
    expect(knowledgeStoreMigrationCycle(folded.migrations.get(planId))).toBe(1);
    expect(folded.appliedPlans.get("prj_migration")).toBe(planId);
  });
});

import { describe, expect, it } from "vitest";

import { normalizationMayRewrite } from "@lervo/repository-knowledge";

import {
  knowledgeStoreViewDisposition,
  knowledgeStoreViewGroups,
} from "../src/knowledge-store-view-classify.js";

const ownerships = [null, "user", "managed_blocks", "lervo_generated"] as const;

describe("convergence harvest classification", () => {
  it("sends every changed path to exactly one destination", () => {
    const paths = [
      "docs/guide.md",
      "README.md",
      "src/index.ts",
      "docs/knowledge/catalog.md",
      "docs/instructions/generated/rule_aaaaaaaaaaaaaaaaaaaaaaaa.md",
      ".agents/skills/review/SKILL.md",
      ".claude/skills/review",
      ".lervo/knowledge/document-normalizations/ab/knormdoc_ab.yaml",
      ".lervo/knowledge/source-lineage/ab/lineage.json",
      ".lervo/knowledge/claims/c.json",
      ".lervo/knowledge/relations/r.json",
      ".lervo/knowledge/history-acceptance.json",
      ".lervo/knowledge/concepts/c.yaml",
      ".lervo/knowledge/instruction-bridges/b.json",
      ".lervo/knowledge/document-layout.yaml",
      ".lervo/knowledge/policy.yaml",
      ".lervo/generated/terminal-hooks/hook.sh",
      ".lervo/knowledge/bundles/x.json",
      ".lervo/unknown.json",
    ];
    for (const path of paths)
      for (const ownership of ownerships) {
        const disposition = knowledgeStoreViewDisposition(path, ownership);
        expect(["item", "proposal", "skip"], `${path} ${ownership}`).toContain(disposition.to);
        if (disposition.to === "skip")
          expect(disposition.reason).toMatch(/^knowledge_store_view_/u);
        if (disposition.to === "item") expect(disposition.itemId).toMatch(/^[a-z]+_[a-f0-9]{24}$/u);
      }
  });

  it("keeps owner rules and skills out of proposals, and proposes everything else outside moved roots", () => {
    expect(knowledgeStoreViewDisposition("docs/guide.md", null)).toEqual({ to: "proposal" });
    expect(knowledgeStoreViewDisposition("docs/guide.md", "managed_blocks")).toEqual({
      to: "proposal",
    });
    // Lervo's own effects outside every moved root land only through a proposal (pli_125217f2).
    expect(knowledgeStoreViewDisposition("docs/generated.md", "lervo_generated")).toEqual({
      to: "proposal",
    });
    expect(
      knowledgeStoreViewDisposition(
        "docs/instructions/generated/rule_aaaaaaaaaaaaaaaaaaaaaaaa.md",
        null,
      ),
    ).toEqual({ to: "skip", reason: "knowledge_store_view_rule_effect" });
    expect(knowledgeStoreViewDisposition(".lervo/knowledge/document-layout.yaml", null)).toEqual({
      to: "proposal",
    });
    expect(
      knowledgeStoreViewDisposition(".lervo/knowledge/instruction-bridges/b.json", null),
    ).toEqual({ to: "proposal" });
    // Any other staying file is a person's to review, never a proposal an agent applies.
    for (const path of [".lervo/knowledge/policy.yaml", ".lervo/generated/terminal-hooks/hook.sh"])
      expect(knowledgeStoreViewDisposition(path, null)).toEqual({
        to: "skip",
        reason: "knowledge_store_view_stays_effect",
      });
    expect(knowledgeStoreViewDisposition(".lervo/knowledge/bundles/x.json", null)).toEqual({
      to: "skip",
      reason: "knowledge_store_view_path_unknown",
    });
    expect(
      knowledgeStoreViewDisposition("docs/knowledge/catalog.md", "lervo_generated"),
    ).toMatchObject({
      to: "item",
      kind: "catalog_entry",
    });
    expect(knowledgeStoreViewDisposition("docs/knowledge/notes.md", "user")).toEqual({
      to: "proposal",
    });
  });

  // A rewrite harvest refuses costs a provider turn, never lands, and stays pending forever.
  it("refuses as a rule effect exactly the paths normalization may not choose", () => {
    const refused = [
      "docs/instructions/generated/rule_aaaaaaaaaaaaaaaaaaaaaaaa.md",
      ".agents/skills/review/SKILL.md",
      ".claude/skills/review/SKILL.md",
      ".codex/skills/review/SKILL.md",
    ];
    const carried = ["docs/guide.md", "docs/instructions/README.md", "README.md", "AGENTS.md"];
    for (const path of [...refused, ...carried])
      for (const ownership of ownerships) {
        const { to } = knowledgeStoreViewDisposition(path, ownership);
        expect(to === "skip", `${path} ${ownership}`).toBe(!normalizationMayRewrite(path));
      }
    expect(refused.filter(normalizationMayRewrite)).toEqual([]);
    expect(carried.filter(normalizationMayRewrite)).toEqual(carried);
  });

  it("groups a normalization record with its changed source and outputs only", () => {
    const record = ".lervo/knowledge/document-normalizations/ab/r.yaml";
    const changed = new Map<string, Uint8Array | null>([
      [record, new TextEncoder().encode("sourcePath: docs/a.md\noutputs:\n  - path: docs/b.md\n")],
      ["docs/a.md", new Uint8Array([1])],
      ["docs/b.md", new Uint8Array([2])],
      ["docs/c.md", new Uint8Array([3])],
    ]);
    expect(knowledgeStoreViewGroups(changed)).toEqual([
      [record, "docs/a.md", "docs/b.md"],
      ["docs/c.md"],
    ]);
  });
});

import { describe, expect, it } from "vitest";

import { knowledgeProposalAttentionItems } from "../src/knowledge-proposal-attention.js";
import { attributeOperatingAttention } from "../src/operating-attention-ownership.js";

describe("links to moved files in the owner's documents (pli_b0304b57)", () => {
  it("is one owner item for every document, which only the owner's word changes", () => {
    const items = knowledgeProposalAttentionItems({
      aged: null,
      unchecked: null,
      links: {
        planId: "kmp_0123456789abcdef01234567",
        documents: ["docs/guide.md", "docs/rules.md"],
        since: "2026-12-03T05:00:00.000Z",
      },
    });
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      kind: "knowledge_links_proposed",
      state: "action_required",
      actionOwner: "user",
      requiresUserAction: true,
      blocking: false,
      documents: ["docs/guide.md", "docs/rules.md"],
    });
    expect(items[0]!.instruction).toContain("docs/guide.md, docs/rules.md");
    expect(items[0]!.instruction).toContain("lervo knowledge proposal apply");
    expect(
      attributeOperatingAttention(items[0]!, new Date("2026-12-03T06:00:00.000Z")).attribution,
    ).toMatchObject({ actor: "owner", inspectCommand: "lervo knowledge proposal list" });
    expect(knowledgeProposalAttentionItems({ aged: null, unchecked: null, links: null })).toEqual(
      [],
    );
  });
});

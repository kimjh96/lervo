import { describe, expect, it } from "vitest";

import { knowledgeRuleTitle, knowledgeSkillSummary } from "../src/index.js";

describe("knowledge store item reading", () => {
  it("takes a rule's first heading after its frontmatter", () => {
    expect(knowledgeRuleTitle("---\nlervo:\n  x: 1\n---\n\n# Use Korean\n\nBody.\n")).toBe(
      "Use Korean",
    );
    expect(knowledgeRuleTitle("# Plain\n")).toBe("Plain");
    expect(knowledgeRuleTitle("No heading at all.\n")).toBeNull();
    expect(knowledgeRuleTitle("---\nunterminated: yes\n# Heading\n")).toBe("Heading");
  });

  it("reads a skill's name and description, and nothing without both", () => {
    expect(
      knowledgeSkillSummary('---\nname: deploy-release\ndescription: "Deploy a release."\n---\n'),
    ).toEqual({ name: "deploy-release", description: "Deploy a release." });
    expect(knowledgeSkillSummary("---\nname: only-name\n---\n")).toBeNull();
    expect(knowledgeSkillSummary("# No frontmatter\n")).toBeNull();
  });
});

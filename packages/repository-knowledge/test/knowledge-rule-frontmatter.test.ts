import { describe, expect, it } from "vitest";

import { knowledgeRuleProfile, knowledgeRuleTextWithLifecycle } from "../src/index.js";

const ruleId = `rule_${"a".repeat(24)}`;
const withFrontmatter = [
  "---",
  "lervo:",
  "  durableInstruction:",
  "    schemaVersion: 1",
  `    ruleId: ${ruleId}`,
  "    authority: explicit_user",
  "---",
  "",
  "# Keep replies short",
  "",
  "Reply in two sentences.",
  "",
].join("\n");
const active = { state: "active", weight: "normal", dormantBecause: null } as const;

function lifecycleOf(text: string) {
  const { state, weight, dormantBecause } = knowledgeRuleProfile(ruleId, text, "")!;
  return { state, weight, dormantBecause };
}

describe("a rule's lifecycle written into its frontmatter (migration.md, Rollback)", () => {
  it("returns the text unchanged when it already reads that way", () => {
    expect(knowledgeRuleTextWithLifecycle(ruleId, withFrontmatter, active)).toBe(withFrontmatter);
  });

  it("sets only the fields that differ and keeps the body and other fields", () => {
    const dormant = { state: "dormant", weight: "required", dormantBecause: "imported" } as const;
    const written = knowledgeRuleTextWithLifecycle(ruleId, withFrontmatter, dormant)!;
    expect(lifecycleOf(written)).toEqual(dormant);
    expect(written).toContain("    authority: explicit_user\n");
    expect(written.endsWith("---\n\n# Keep replies short\n\nReply in two sentences.\n")).toBe(true);
    // A rule made active again drops back to what its text says.
    const retired = { state: "retired", weight: "normal", dormantBecause: null } as const;
    expect(lifecycleOf(knowledgeRuleTextWithLifecycle(ruleId, withFrontmatter, retired)!)).toEqual(
      retired,
    );
  });

  it("keeps a long value the owner wrote on one line unfolded", () => {
    const note = `    note: ${"keep this exactly as the owner wrote it ".repeat(4).trim()}`;
    const text = withFrontmatter.replace(
      "    authority: explicit_user\n",
      `    authority: explicit_user\n${note}\n`,
    );
    const dormant = { state: "dormant", weight: "normal", dormantBecause: "imported" } as const;
    expect(knowledgeRuleTextWithLifecycle(ruleId, text, dormant)).toContain(`\n${note}\n`);
  });

  it("adds frontmatter to a rule that has none", () => {
    const superseded = { state: "superseded", weight: "normal", dormantBecause: null } as const;
    const written = knowledgeRuleTextWithLifecycle(ruleId, "# Plain rule\n\nBody.\n", superseded)!;
    expect(
      written.startsWith("---\nlervo:\n  durableInstruction:\n    state: superseded\n---\n"),
    ).toBe(true);
    expect(lifecycleOf(written)).toEqual(superseded);
  });

  it("refuses frontmatter it cannot read or extend instead of guessing", () => {
    const dormant = { state: "dormant", weight: "normal", dormantBecause: "unused" } as const;
    expect(
      knowledgeRuleTextWithLifecycle(ruleId, "---\nlervo: [\n---\n\n# Rule\n", dormant),
    ).toBeNull();
    expect(
      knowledgeRuleTextWithLifecycle(ruleId, "---\nlervo: true\n---\n\n# Rule\n", dormant),
    ).toBeNull();
    expect(knowledgeRuleTextWithLifecycle(ruleId, "No title here.\n", dormant)).toBeNull();
  });
});

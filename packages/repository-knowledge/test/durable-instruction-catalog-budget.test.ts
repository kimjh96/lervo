import { describe, expect, it } from "vitest";

import {
  catalogRuleTexts,
  durableInstructionCatalogEntry,
  inspectDurableInstructionCatalog,
  MAXIMUM_CATALOG_TEXT_BYTES,
  type RepositoryKnowledgePolicy,
  type RepositoryKnowledgeScan,
} from "../src/index.js";

const policy = { publication: { language: "en" } } as RepositoryKnowledgePolicy;
const scan = { snapshotId: "snap", sources: [] } as unknown as RepositoryKnowledgeScan;

/** A rule of about 1.9 KiB, like the larger owner rules. */
function rule(index: number) {
  const id = `rule_${String(index).padStart(24, "0")}`;
  const content = `---\nlervo:\n  durableInstruction:\n    ruleId: ${id}\n---\n\n# Rule ${index}\n\n${"Keep this. ".repeat(170)}\n`;
  return { path: `docs/instructions/generated/${id}.md`, content };
}

describe("the capture catalog's bounds (ADR-0702 decision 3)", () => {
  it("names all 64 rules, quotes them while 64 KiB lasts, and keeps every text for checks", () => {
    const rules = Array.from({ length: 64 }, (_, index) => rule(index));
    const catalog = inspectDurableInstructionCatalog({ policy, scan, ownerRules: rules });
    const entries = catalog.semanticCatalog.canonicalInstructions.entries;
    expect(catalog.complete).toBe(true);
    expect(entries.map((entry) => entry.path)).toEqual(rules.map((r) => r.path));
    const quoted = entries.filter((entry) => entry.excerpt.length > 100);
    const titled = entries.filter((entry) => entry.excerpt.length <= 100);
    expect(quoted.length).toBeGreaterThan(0);
    expect(titled.length).toBeGreaterThan(0);
    expect(titled[0]!.excerpt).toBe(`# Rule ${quoted.length}`);
    expect(
      quoted.reduce((sum, entry) => sum + Buffer.byteLength(entry.excerpt, "utf8"), 0),
    ).toBeLessThanOrEqual(MAXIMUM_CATALOG_TEXT_BYTES);
    // Checks of replaced and later rules still read each rule's text.
    const last = rules.at(-1)!;
    expect(catalogRuleTexts(catalog).find((entry) => entry.path === last.path)?.excerpt).toBe(
      durableInstructionCatalogEntry(last).excerpt,
    );
  });

  it("is incomplete only past 256 sources", () => {
    const many = Array.from({ length: 257 }, (_, index) => rule(index));
    expect(inspectDurableInstructionCatalog({ policy, scan, ownerRules: many }).complete).toBe(
      false,
    );
  });
});

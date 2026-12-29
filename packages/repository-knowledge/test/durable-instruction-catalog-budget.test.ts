import { describe, expect, it } from "vitest";

import {
  catalogRuleTexts,
  inspectDurableInstructionCatalog,
  MAXIMUM_CATALOG_TEXT_BYTES,
  type RepositoryKnowledgePolicy,
  type RepositoryKnowledgeScan,
} from "../src/index.js";

const policy = { publication: { language: "en" } } as RepositoryKnowledgePolicy;
const scan = { snapshotId: "snap", sources: [] } as unknown as RepositoryKnowledgeScan;

/** A rule of about 5.6 KiB, so 64 of them pass the budget. */
function rule(index: number) {
  const id = `rule_${String(index).padStart(24, "0")}`;
  const content = `---\nlervo:\n  durableInstruction:\n    ruleId: ${id}\n---\n\n# Rule ${index}\n\n${"Keep this. ".repeat(500)}\n`;
  // Rule 0 is the newest; the version is the store version its text became current in.
  return { path: `docs/instructions/generated/${id}.md`, content, version: 1000 - index };
}

describe("the capture catalog's bounds (ADR-0702 decision 3)", () => {
  it("names all 64 rules, quotes the newest while the budget lasts, and keeps every text for checks", () => {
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
    // The newest rules keep their text; the oldest are named by title.
    expect(entries[0]!.excerpt.length).toBeGreaterThan(100);
    expect(entries.at(-1)!.excerpt).toBe("# Rule 63");
    expect(
      quoted.reduce((sum, entry) => sum + Buffer.byteLength(entry.excerpt, "utf8"), 0),
    ).toBeLessThanOrEqual(MAXIMUM_CATALOG_TEXT_BYTES);
    // Checks of replaced and later rules still read each rule's text.
    const last = rules.at(-1)!;
    expect(catalogRuleTexts(catalog).find((entry) => entry.path === last.path)?.excerpt).toBe(
      last.content,
    );
  });

  it("carries a text past 2 KiB to its last sentence, with the parts that no longer hold", () => {
    const partsNote = '\nWhat these sentences ask for has ended:\n- "Keep this."';
    const long = { ...rule(1), partsNote };
    const catalog = inspectDurableInstructionCatalog({ policy, scan, ownerRules: [long] });
    const [entry] = catalog.semanticCatalog.canonicalInstructions.entries;
    expect(entry!.excerpt).toBe(`${long.content}${partsNote}`);
    expect(catalogRuleTexts(catalog)[0]!.excerpt).toBe(entry!.excerpt);
    // The note is no part of the rule's text, so the rule's hash is its text's.
    expect(entry!.contentHash).toBe(
      inspectDurableInstructionCatalog({ policy, scan, ownerRules: [rule(1)] }).semanticCatalog
        .canonicalInstructions.entries[0]!.contentHash,
    );
  });

  it("quotes the newest rules first whatever their paths", () => {
    const rules = Array.from({ length: 64 }, (_, index) => ({ ...rule(index), version: index }));
    const entries = inspectDurableInstructionCatalog({ policy, scan, ownerRules: rules })
      .semanticCatalog.canonicalInstructions.entries;
    expect(entries[0]!.excerpt).toBe("# Rule 0");
    expect(entries.at(-1)!.excerpt.length).toBeGreaterThan(100);
  });

  it("is incomplete only past 256 sources", () => {
    const many = Array.from({ length: 257 }, (_, index) => rule(index));
    expect(inspectDurableInstructionCatalog({ policy, scan, ownerRules: many }).complete).toBe(
      false,
    );
  });
});

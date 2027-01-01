import { describe, expect, it } from "vitest";

import { headerRelationsHeld } from "../src/index.js";

const PATH = "docs/decisions/0001-a.md";
const document = (header: string, body = "Text.") =>
  `# A\n\nStatus: \`accepted\`\n${header}\n## Context\n\n${body}\n`;
const line = (label: string, number: string, note = "") =>
  `${label}: [ADR-${number}](${number}-x.md)${note}\n`;
const held = (base: string, proposed: string, current: string) =>
  headerRelationsHeld({ path: PATH, base, proposed, current });

describe("headerRelationsHeld", () => {
  const base = document(line("Amends", "0009"));
  const added = line("Amended by", "0002", " (what it changes)");

  it("holds when the current header states the added relation in other words", () => {
    const proposed = document(line("Amends", "0009") + added);
    expect(
      held(base, proposed, document(line("Amended by", "0002", " (said another way)"), "Other.")),
    ).toBe(true);
    expect(held(base, proposed, document(line("Amended by", "0003")))).toBe(false);
    // The other direction is another relation.
    expect(held(base, proposed, document(line("Amends", "0002")))).toBe(false);
  });

  it("holds for the first relation of a header, with the empty line it brings", () => {
    expect(
      held(
        "# A\n\nText.\n",
        `# A\n\n${added}\nText.\n`,
        `# A\n\n${line("Amended by", "0002")}\nNew.\n`,
      ),
    ).toBe(true);
  });

  it("does not hold when one of several added relations is missing", () => {
    const proposed = document(line("Amends", "0009") + added + line("Amended by", "0003"));
    expect(held(base, proposed, document(line("Amended by", "0002")))).toBe(false);
  });

  it("judges nothing but added relations", () => {
    const current = document(line("Amends", "0009") + added);
    // It changes the body too, changes the status, takes a relation away, or adds none.
    expect(held(base, document(line("Amends", "0009") + added, "New text."), current)).toBe(false);
    expect(
      held(base, current.replace("`accepted`", "superseded by [ADR-0002](0002-x.md)"), current),
    ).toBe(false);
    expect(held(base, document(added), current)).toBe(false);
    expect(held(base, base, current)).toBe(false);
  });

  it("does not hold when the proposal also changes what a line of its base says", () => {
    const limit = (seconds: number) => line("Amends", "0009", ` (the limit is ${seconds} seconds)`);
    const current = document(limit(5) + line("Amended by", "0002", " (said another way)"));
    expect(held(document(limit(5)), document(limit(5) + added), current)).toBe(true);
    expect(held(document(limit(5)), document(limit(8) + added), current)).toBe(false);
  });
});

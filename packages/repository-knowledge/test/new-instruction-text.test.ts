// ADR-1219: which words of the instructions are new, whatever else a rewrite did to them.
import { describe, expect, it } from "vitest";

import {
  linkedInstructionDocuments,
  newInstructionText,
  saysInstruction,
} from "../src/new-instruction-text.js";

const ENTRY = "AGENTS.md";
const found = (before: Record<string, string>, now: Record<string, string>) =>
  newInstructionText({
    entryPath: ENTRY,
    before: new Map(Object.entries(before)),
    now: new Map(Object.entries(now)),
  });

describe("the new text of the instructions", () => {
  it("quotes every new sentence and row of the entrypoint, and no old one", () => {
    const rows = "| Kind | Rule |\n| --- | --- |\n| a | keep |";
    const { texts } = found(
      { [ENTRY]: `# A\n\n## Work\n\nRun the tests. Push.\n\n${rows}\n` },
      {
        [ENTRY]: `# A\n\n## Work\n\nRun the tests. **Ask first.** Push.\n\n${rows}\n| b | drop |\n\n- Name the base.\n`,
      },
    );
    expect(texts).toEqual([
      {
        path: ENTRY,
        heading: "Work",
        statements: ["**Ask first.**", "| b | drop |", "Name the base."],
        names: [],
      },
    ]);
  });

  it("takes wrapped, split, moved, and newly emphasized words for the old ones", () => {
    const { texts, changed } = found(
      {
        [ENTRY]: "## Work\n\nRun the tests you touched. See [the guide](docs/a.md).\n",
        "docs/a.md": "## Old\n\nKeep the lock short.\n",
      },
      {
        [ENTRY]:
          "## Work\n\n- Run the tests\n  you **touched**.\n- See [the guide](docs/b/a.md).\n\nKeep the lock short.\n",
        "docs/b/a.md": "## Renamed\n\nKeep the lock short.\n",
      },
    );
    expect({ texts, changed }).toEqual({ texts: [], changed: [] });
  });

  it("quotes how a new section of a linked document opens, and counts new text elsewhere", () => {
    const { texts, changed } = found(
      { [ENTRY]: "See [a](docs/a.md).\n", "docs/a.md": "# A\n\n## Kept\n\nOld words.\n" },
      {
        [ENTRY]: "See [a](docs/a.md).\n",
        "docs/a.md":
          "# A\n\n## Kept\n\nOld words. New words.\n\n## Numbers\n\nTake a number with [ADR-1](x.md). It prints a name:\n\n```sh\nnode scripts/take.mjs <title>\n```\n\nMore on how it works.\n",
      },
    );
    expect(texts).toEqual([
      {
        path: "docs/a.md",
        heading: "Numbers",
        statements: [
          "Take a number with ADR-1.",
          "It prints a name:",
          "```sh\nnode scripts/take.mjs <title>\n```",
        ],
        names: ["scripts/take.mjs"],
      },
    ]);
    expect(changed).toEqual([{ path: "docs/a.md", sections: 1 }]);
  });

  it("leaves out header lines, front matter, and a line that is only a link", () => {
    const { texts, changed } = found(
      { [ENTRY]: "# A\n" },
      {
        [ENTRY]:
          "---\nname: a\n---\n# A\n\nStatus: `accepted`\nAmended by: [ADR-2](docs/b.md) (one part)\n\n- [The guide](docs/c.md)\n",
      },
    );
    expect({ texts, changed }).toEqual({ texts: [], changed: [] });
  });

  it("finds the documents the entrypoint links or names, once each", () => {
    const content =
      "Read [a](docs/a.md#part), `docs/b.md`, [again](docs/a.md), `src/c.ts`, [me](AGENTS.md), and [out](https://x.test/d.md).";
    expect(new Set(linkedInstructionDocuments({ path: ENTRY, content }))).toEqual(
      new Set(["docs/a.md", "docs/b.md"]),
    );
    expect(linkedInstructionDocuments({ path: ENTRY, content })).toHaveLength(2);
  });

  it("finds a statement in a document that wraps or emphasizes it", () => {
    expect(saysInstruction("- Merge *approved*\n  heads only.", "Merge approved heads only.")).toBe(
      true,
    );
    expect(saysInstruction("Merge heads only.", "Merge approved heads only.")).toBe(false);
  });
});

import { describe, expect, it } from "vitest";

import { documentCodeNameMentions } from "../src/document-named-identifiers.js";

const names = (content: string) => documentCodeNameMentions(content).map(({ name }) => name);

describe("the code names a document states (ADR-1066)", () => {
  it("reads a whole code span as one name, at every line that states it", () => {
    expect(
      documentCodeNameMentions(
        [
          "# Runtime",
          "",
          "`admitFinding()` calls `stage_fence_key` and `LoopRunner`.",
          "Then `admitFinding` again, and `admitFinding()`.",
        ].join("\n"),
      ),
    ).toEqual([
      { name: "admitFinding", lines: [3, 4] },
      { name: "stage_fence_key", lines: [3] },
      { name: "LoopRunner", lines: [3] },
    ]);
  });

  it("leaves out what is no name of its own", () => {
    // Short words, plain words, file names, commands, parts of a longer span, prose, and record IDs.
    expect(names("`runCycle` `observation` `admitFinding.ts` `lervo admitFinding`")).toEqual([]);
    expect(names("`admitFinding(state)` and `const admitFinding` and admitFinding")).toEqual([]);
    expect(names("`memory_d9f885213b54726c6e344621` and `rule_8bc93ef946007a85844212b6`")).toEqual(
      [],
    );
  });

  it("reads a path from the repository's root, without its position or closing slash", () => {
    expect(
      documentCodeNameMentions(
        "`src/runtime.ts:12` and `src/runtime.ts:12-40`\n`src/runtime.ts:3:9` in `src/`, `docs/a b.md`, `docs/specs/`\n",
      ),
    ).toEqual([
      { name: "src/runtime.ts", lines: [1, 2] },
      { name: "docs/specs", lines: [2] },
    ]);
    expect(names("`@lervo/ade` and `.lervo/roles/lead.json`")).toEqual([
      "@lervo/ade",
      ".lervo/roles/lead.json",
    ]);
  });

  it("leaves out what is no path of its own", () => {
    // A glob, a placeholder, a URL, an absolute, relative, or home path, and a command.
    expect(
      names(
        "`src/*.ts` `src/<name>.ts` `https://example.com/a` `/usr/bin` `../src/a.ts` `./src/a.ts` `~/a/b` `cat src/a.ts`",
      ),
    ).toEqual([]);
  });

  it("leaves out fences and the lines that tell of a removal or of the past", () => {
    expect(names("```ts\n`admitFinding`\n```\n")).toEqual([]);
    expect(names("`admitFinding` was removed.\n")).toEqual([]);
    expect(names("The stage calls `admitFinding` (removed).\n")).toEqual([]);
    for (const past of ["no longer calls", "has retired", "dropped", "is replaced by"])
      expect(names(`The stage ${past} \`admitFinding\`.\n`)).toEqual([]);
    // Another line still states it as current.
    expect(documentCodeNameMentions("`admitFinding` was removed.\nCall `admitFinding`.\n")).toEqual(
      [{ name: "admitFinding", lines: [2] }],
    );
  });
});

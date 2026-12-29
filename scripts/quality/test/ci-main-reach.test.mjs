import { describe, expect, it } from "vitest";

import { mainReach, sharedInput } from "../lib/ci-main-reach.mjs";

const nothing = { everywhere: [], samePaths: [], listedPaths: [], ade: [] };

describe("what a newer main reaches (ADR-0786, ADR-1035)", () => {
  it("treats root files other than Markdown, the CI checks and workflows as shared inputs", () => {
    for (const path of ["package.json", "pnpm-lock.yaml", "scripts/quality/lib/a.mjs"])
      expect(sharedInput(path), path).toBe(true);
    expect(sharedInput(".github/workflows/code-quality.yml")).toBe(true);
    for (const path of ["AGENTS.md", "packages/core/package.json", "scripts/release/a.mjs"])
      expect(sharedInput(path), path).toBe(false);
  });

  it("reaches every pull request by a shared input, and one by a path both changed", () => {
    const reach = mainReach({ changed: ["package.json", "apps/cli/src/a.ts"] });
    expect(reach({ files: ["docs/b.md"] })).toEqual({ ...nothing, everywhere: ["package.json"] });
    expect(reach({ files: ["apps/cli/src/a.ts", "docs/b.md"] })).toEqual({
      ...nothing,
      everywhere: ["package.json"],
      samePaths: ["apps/cli/src/a.ts"],
    });
  });

  it("reaches through a list only by the entries it changed", () => {
    const reach = mainReach({
      changed: [".prettierignore"],
      listed: new Map([[".prettierignore", ["docs/a"]]]),
    });
    expect(reach({ files: ["docs/a/b.md"] })).toEqual({ ...nothing, listedPaths: ["docs/a/b.md"] });
    expect(reach({ files: ["docs/c.md"] })).toEqual(nothing);
    const list = { files: [".prettierignore"] };
    expect(
      reach({ ...list, entries: new Map([[".prettierignore", ["docs/a/b.md"]]]) }).samePaths,
    ).toEqual([".prettierignore"]);
    expect(
      reach({ ...list, entries: new Map([[".prettierignore", ["docs/c.md"]]]) }).samePaths,
    ).toEqual([]);
    expect(reach(list).samePaths).toEqual([".prettierignore"]);
  });

  it("reaches an ADE change by any ADE change of main", () => {
    const reach = mainReach({ changed: ["apps/ade/src/a.ts", "apps/cli/src/a.ts"] });
    expect(reach({ files: ["packages/ui/src/b.tsx"] }).ade).toEqual(["apps/ade/src/a.ts"]);
    expect(reach({ files: ["apps/cli/src/b.ts"] })).toEqual(nothing);
  });

  it("reaches through an ADE release only by a path both changed (ADR-1086)", () => {
    const released = ["apps/ade/Cargo.lock"];
    const reach = mainReach({ changed: [...released, "apps/ade/src/a.ts"], released });
    expect(reach({ files: ["apps/ade/src/b.ts"] }).ade).toEqual(["apps/ade/src/a.ts"]);
    const alone = mainReach({ changed: released, released });
    expect(alone({ files: ["apps/ade/src/b.ts"] })).toEqual(nothing);
    expect(alone({ files: released }).samePaths).toEqual(released);
  });
});

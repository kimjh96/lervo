import { describe, expect, it } from "vitest";

import {
  compileKnowledgeIntakeDisposition,
  compileKnowledgeScannerExclusion,
  compileRepositoryPathPatterns,
  knowledgeIntakePolicy,
  knowledgeScannerExcludes,
} from "../src/knowledge-intake-policy.js";
import { defaultRepositoryKnowledgePolicy } from "../src/policy.js";

describe("compiled scanner exclusion", () => {
  it("preserves existing wildcard, literal, directory-root, and transient-cache semantics", () => {
    const paths = [
      "",
      "src",
      "src/a.ts",
      "a/b/c.md",
      "node_modules",
      "node_modules/a.js",
      "a/node_modules",
      "a/node_modules/pkg/a.js",
      ".cache",
      "a/.cache/data.json",
      "literal[1]+(x).md",
      "한글/문서.md",
      "a/b",
      "a/b/",
      "a/b/c",
    ];
    const patterns = [
      [],
      ["**"],
      ["*.md"],
      ["src/**"],
      ["a/*"],
      ["**/b/**"],
      ["literal[1]+(x).md"],
      ["한글/**"],
      defaultRepositoryKnowledgePolicy.exclude,
    ];
    for (const exclude of patterns) {
      const policy = { exclude };
      const compiled = compileKnowledgeScannerExclusion(policy);
      for (const path of paths)
        expect(compiled(path), JSON.stringify({ exclude, path })).toBe(
          knowledgeScannerExcludes(path, policy),
        );
    }
    expect(compileKnowledgeScannerExclusion({ exclude: ["src/**"] })("src")).toBe(true);
    expect(compileKnowledgeScannerExclusion({ exclude: ["*.md"] })("a/b.md")).toBe(false);
  });

  it("matches as the whole expression does, whatever literal a pattern has", () => {
    const plain = (pattern: string) =>
      new RegExp(
        `^${pattern
          .replace(/[.+^${}()|[\]\\]/gu, "\\$&")
          .split("**")
          .map((part) => part.replaceAll("*", "[^/]*"))
          .join(".*")}$`,
        "u",
      );
    const parts = ["a", "b.c", "*", "**", "x*", "*.md", "**/y", "[1]"];
    const names = ["a", "b.c", "bxc", "x", "xy", "n.md", "y", "[1]", ""];
    const paths = names.flatMap((one) => [
      one,
      ...names.flatMap((two) => [`${one}/${two}`, ...names.map((last) => `${one}/${two}/${last}`)]),
    ]);
    for (const pattern of parts.flatMap((one) => [one, ...parts.map((two) => `${one}/${two}`)])) {
      const compiled = compileRepositoryPathPatterns([pattern]);
      const forms = [pattern, ...(pattern.endsWith("/**") ? [pattern.slice(0, -3)] : [])].map(
        plain,
      );
      const matched = paths.filter((path) => forms.some((form) => form.test(path)));
      expect(paths.filter(compiled), pattern).toEqual(matched);
    }
  });

  it("reads the character before a question mark as one that may be absent", () => {
    const matched = (pattern: string, paths: readonly string[]) =>
      paths.filter(compileRepositoryPathPatterns([pattern]));
    expect(matched("**/*.mdx?", ["a/b.md", "a/b.mdx", "a/b.mdx?", "a/b.txt"])).toEqual([
      "a/b.md",
      "a/b.mdx",
    ]);
    expect(
      matched("private/drafts?/**", ["private/draft", "private/draft/a.md", "private/drafts/a.md"]),
    ).toEqual(["private/draft", "private/draft/a.md", "private/drafts/a.md"]);
  });

  it("reads one policy for many paths as it reads each path alone", () => {
    const intake = knowledgeIntakePolicy({ exclude: ["out/**", "*.note"] });
    const paths = ["out", "out/a.ts", "a.note", "src/a.note", "src/a.ts", "a/.cache/data.json"];
    const disposition = compileKnowledgeIntakeDisposition(intake);
    expect(paths.map(disposition)).toEqual(
      paths.map((path) => compileKnowledgeIntakeDisposition(intake)(path)),
    );
    expect(paths.map(disposition)).toEqual([
      "generated",
      "generated",
      "generated",
      "reviewable",
      "reviewable",
      "generated",
    ]);
  });

  it("captures only this observation's policy and recompiles changed policy on the next observation", () => {
    const policy = { exclude: ["old/**"] };
    const old = compileKnowledgeScannerExclusion(policy);
    policy.exclude[0] = "new/**";
    const current = compileKnowledgeScannerExclusion(policy);
    expect([old("old/file"), old("new/file")]).toEqual([true, false]);
    expect([current("old/file"), current("new/file")]).toEqual([false, true]);
  });
});

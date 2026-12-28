import { describe, expect, it } from "vitest";

import {
  failingPlaces,
  knowledgeGlobMatch,
  lessonPaths,
  lessonScope,
  namedFiles,
} from "../src/index.js";

describe("the files a lesson is about", () => {
  it("are those its words name, and none when they name none", () => {
    const files = { changed: [], repository: ["src/parser.ts", "a/index.ts", "b/index.ts"] };
    expect(namedFiles("parser.ts:4 is wrong", files)).toEqual(["src/parser.ts"]);
    expect(namedFiles("index.ts is wrong", files)).toEqual([]);
    expect(namedFiles("That is a stopgap.", files)).toEqual([]);
  });

  it("tells where a check failed from the tools it only ran (ADR-1074)", () => {
    const files = ["test/a.test.ts", "src/deep/parser.ts", "scripts/check-docs.mjs", "docs/a.md"];
    const output = [
      "$ node scripts/check-docs.mjs && vitest run test/a.test.ts",
      "checks failed; see docs/a.md: read it first",
      "Start at 10:00:12 on 127.0.0.1:8080, v1.2.3",
    ].join(" | ");
    expect(failingPlaces(output, files)).toEqual([]);
    const failed = `${output} | test/a.test.ts:12 AssertionError ❯ parser.ts:4:2 ❯ gone.ts:9`;
    expect(failingPlaces(failed, files)).toEqual(["test/a.test.ts", "src/deep/parser.ts"]);
  });

  it("names the directories of a change larger than an entry's 16 paths, never refusing it", () => {
    const files = [
      ...Array.from({ length: 12 }, (_, at) => `apps/cli/src/work-${at}.ts`),
      ...Array.from({ length: 8 }, (_, at) => `packages/schemas/src/s-${at}.ts`),
    ];
    expect(lessonPaths(files)).toEqual(["apps/cli/src/", "packages/schemas/src/"]);
    expect(lessonPaths(["a.ts", "b.ts"])).toEqual(["a.ts", "b.ts"]);
    // No file's delivery matches the repository itself, so what is at its root stays.
    const atRoot = Array.from({ length: 40 }, (_, at) => `f${at}.ts`);
    expect(lessonPaths(atRoot)).toEqual(atRoot.slice(0, 16));
    const above = lessonPaths([...atRoot, ...files]);
    expect(above).toEqual(["apps/", "packages/", ...atRoot.slice(0, 14)]);
    expect(above.some((path) => knowledgeGlobMatch(path, files[0]!) !== null)).toBe(true);
  });

  it("hold a change's own files beside its folders, up to 512 (ADR-1074)", () => {
    const files = (count: number) =>
      Array.from({ length: count }, (_, at) => `apps/cli/s-${at}.ts`);
    expect(lessonScope(files(16))).toEqual({ paths: files(16) });
    // A file named twice is one file.
    expect(lessonScope([...files(16), "apps/cli/s-0.ts"])).toEqual({ paths: files(16) });
    expect(lessonScope(files(17))).toEqual({ paths: ["apps/cli/"], files: files(17) });
    expect(lessonScope(files(512)).files).toHaveLength(512);
    expect(lessonScope(files(513))).toEqual({ paths: ["apps/cli/"] });
  });
});

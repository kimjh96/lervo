import { describe, expect, it } from "vitest";

import { knowledgeGlobMatch, lessonPaths, namedFiles } from "../src/index.js";

describe("the files a lesson is about", () => {
  it("are those its words name, and none when they name none", () => {
    const files = { changed: [], repository: ["src/parser.ts", "a/index.ts", "b/index.ts"] };
    expect(namedFiles("parser.ts:4 is wrong", files)).toEqual(["src/parser.ts"]);
    expect(namedFiles("index.ts is wrong", files)).toEqual([]);
    expect(namedFiles("That is a stopgap.", files)).toEqual([]);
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
});

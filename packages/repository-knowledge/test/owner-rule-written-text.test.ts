import { describe, expect, it } from "vitest";

import { writtenParts, writtenQuote } from "../src/owner-rule-written-text.js";

const head = (path: string) => `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n`;
const hunk = (at: number, lines: string[]) =>
  `@@ -${at},0 +${at},${lines.length} @@\n${lines.map((line) => `+${line}\n`).join("")}`;

describe("the parts of a commit a judgment reads (ADR-0966)", () => {
  it("puts small files together and starts a part where the next file does not fit", () => {
    const files = ["a.ts", "b.ts", "c.ts"].map((path) => ({
      path,
      diff: head(path) + hunk(1, ["x".repeat(100)]),
    }));
    const limit = files[0]!.diff.length * 2;
    expect(writtenParts(files, limit)).toEqual({
      parts: [files.slice(0, 2), [files[2]]],
      notRead: [],
    });
  });

  it("cuts a long file at its hunks, then its lines, each piece with the file's head", () => {
    const first = hunk(1, ["a".repeat(80)]);
    const long = hunk(50, ["b".repeat(80), "c".repeat(80)]);
    const file = { path: "a.ts", diff: head("a.ts") + first + long };
    const { parts, notRead } = writtenParts([file], head("a.ts").length + 130);
    const pieces = parts.flat();
    expect(notRead).toEqual([]);
    expect(pieces.length).toBeGreaterThan(1);
    expect(pieces.every(({ path, diff }) => path === "a.ts" && diff.startsWith(head("a.ts")))).toBe(
      true,
    );
    expect(pieces.map(({ diff }) => diff.slice(head("a.ts").length)).join("")).toBe(first + long);
  });

  it("names a file not read whole when one of its lines is longer than a part", () => {
    const file = { path: "a.json", diff: head("a.json") + hunk(1, ["kept", "x".repeat(900)]) };
    const { parts, notRead } = writtenParts([file], 200);
    expect(notRead).toEqual(["a.json"]);
    expect(parts.flat()[0]!.diff).toContain("+kept");
  });
});

describe("a quote of a written line (ADR-0966)", () => {
  const diff = `${head("a.ts")}@@ -1,2 +1,2 @@\n const kept = 1;\n-const old = 2;\n+  const added = 3;\n`;
  it("stands only when one added line holds it, with or without the diff's mark", () => {
    expect(writtenQuote(diff, "const added = 3;")).toBe("const added = 3;");
    expect(writtenQuote(diff, "+  const added = 3;")).toBe("const added = 3;");
    for (const quote of ["const kept = 1;", "const old = 2;", "b/a.ts", "added = 4", " "])
      expect(writtenQuote(diff, quote)).toBeNull();
  });
});

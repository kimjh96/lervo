import { describe, expect, it } from "vitest";

import { movedLinesAsContext, writtenParts, writtenQuote } from "../src/owner-rule-written-text.js";

const head = (path: string) => `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n`;
const hunk = (at: number, lines: string[]) =>
  `@@ -${at},0 +${at},${lines.length} @@\n${lines.map((line) => `+${line}\n`).join("")}`;

describe("the parts of a commit a judgment reads (ADR-0968)", () => {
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

describe("a quote of a written line (ADR-0968)", () => {
  const diff = `${head("a.ts")}@@ -1,2 +1,2 @@\n const kept = 1;\n-const old = 2;\n+  const added = 3;\n`;
  it("stands only when one added line holds it, with or without the diff's mark", () => {
    expect(writtenQuote(diff, "const added = 3;")).toBe("const added = 3;");
    expect(writtenQuote(diff, "+  const added = 3;")).toBe("const added = 3;");
    for (const quote of ["const kept = 1;", "const old = 2;", "b/a.ts", "added = 4", " "])
      expect(writtenQuote(diff, quote)).toBeNull();
  });
});

describe("a line a commit only moved (ADR-0968)", () => {
  const file = (path: string, ...lines: string[]) => ({
    path,
    diff: `${head(path)}@@ -1,9 +1,9 @@\n${lines.map((line) => `${line}\n`).join("")}`,
  });
  const read = (...files: { path: string; diff: string }[]) =>
    movedLinesAsContext(files).map(({ path, diff }) =>
      diff.slice(head(path).length).split("\n").slice(1, -1),
    );

  it("is context in the file it went to, whatever its indent, and cannot be quoted", () => {
    const files = [
      file("a.ts", "-wait(500);", " keep();"),
      file("b.ts", "+  wait(500);", "+wait(900);"),
    ];
    expect(read(...files)).toEqual([
      ["-wait(500);", " keep();"],
      ["   wait(500);", "+wait(900);"],
    ]);
    const [, to] = movedLinesAsContext(files);
    expect(writtenQuote(to!.diff, "wait(500);")).toBeNull();
    expect(writtenQuote(to!.diff, "wait(900);")).toBe("wait(900);");
  });

  it("is context when it moved within one file", () => {
    expect(read(file("a.ts", "+wait(500);", " keep();", "-wait(500);"))).toEqual([
      [" wait(500);", " keep();", "-wait(500);"],
    ]);
  });

  it("stays written when the commit adds more of it than it removes", () => {
    const added = file("b.ts", "+wait(500);", "+wait(500);");
    expect(read(file("a.ts", "-wait(500);"), added)[1]).toEqual(["+wait(500);", "+wait(500);"]);
    expect(read(file("a.ts", "-wait(500);", "-wait(500);"), added)[1]).toEqual([
      " wait(500);",
      " wait(500);",
    ]);
  });

  it("is told by the lines of a hunk, never by a file's head", () => {
    const heads = [file("a.ts", "-++ b/b.ts"), file("b.ts", "+-- a/a.ts", "+wait(500);")];
    expect(movedLinesAsContext(heads)).toEqual(heads);
    // A file that became a link is two diffs, so a head can follow a hunk.
    const link = file("a.ts", "-++ b/a.ts").diff + file("a.ts", "+b.ts").diff;
    expect(movedLinesAsContext([{ path: "a.ts", diff: link }])[0]!.diff).toBe(link);
  });
});

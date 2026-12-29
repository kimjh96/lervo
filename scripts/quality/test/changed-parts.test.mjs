import { describe, expect, it } from "vitest";

import { linesOfDiff } from "../lib/changed-lines.mjs";
import { changedParts, exportedNames, withoutPart } from "../lib/changed-parts.mjs";

const all = (text) => new Set(text.split("\n").map((_, index) => index + 1));
const edits = (text, lines = all(text)) =>
  changedParts("a.ts", text, lines).map((part) => [part.how, withoutPart(text, part)]);

describe("the removable parts of changed lines", () => {
  it("takes out a statement, a throw, and a bare return", () => {
    expect(edits("save(); ")).toEqual([["left out", "; "]]);
    expect(edits("throw error;")).toEqual([["left out", ";"]]);
    expect(edits("function f() { return; }")).toEqual([["left out", "function f() { ; }"]]);
  });

  it("takes a condition both ways, and a loop only as never entered", () => {
    expect(edits("if (a) b;")).toEqual([
      ["never", "if (false) b;"],
      ["always", "if (true) b;"],
      ["left out", "if (a) ;"],
    ]);
    expect(edits("while (a) ;")).toEqual([["never", "while (false) ;"]]);
  });

  it("takes out each side of a choice", () => {
    expect(edits("x = a ? b : c;").slice(1)).toEqual([
      ["always the first", "x = (b);"],
      ["always the second", "x = (c);"],
    ]);
    for (const sign of ["&&", "||", "??"])
      expect(edits(`const x = a ${sign} b;`)).toEqual([
        ["without the right side", "const x = (a);"],
        ["without the left side", "const x = (b);"],
      ]);
    expect(edits("const x = a + b;")).toEqual([]);
  });

  it("takes out a not, a wait, a list member, a property, and a text's value", () => {
    expect(edits("const x = !a;")).toEqual([["without the not", "const x = a;"]]);
    expect(edits("const x = -a;")).toEqual([]);
    expect(edits("const x = await a;")).toEqual([["without waiting", "const x = (a);"]]);
    expect(edits("const x = [a, b];")).toEqual([
      ["element left out", "const x = [b];"],
      ["element left out", "const x = [a];"],
    ]);
    expect(edits("const x = { a, b: 1 };")).toEqual([
      ["property left out", "const x = { b: 1 };"],
      ["property left out", "const x = { a };"],
    ]);
    expect(edits("const x = `n ${a}`;")).toEqual([["empty text", 'const x = `n ${""}`;']]);
  });

  it("unsets an argument that is a value, and takes a call off what it was called on", () => {
    expect(edits("const x = list.map(a, () => b);")).toEqual([
      ["argument unset", "const x = list.map(undefined, () => b);"],
      ["call left out", "const x = list;"],
    ]);
    expect(edits("list.push(undefined);").map(([how]) => how)).toEqual(["left out"]);
  });

  it("leaves types, imports, and unchanged lines alone", () => {
    expect(edits('import a from "a";\ntype B = [1, 2];\ninterface C { d: [1] }')).toEqual([]);
    const text = "first();\nsecond();\nthird();";
    expect(changedParts("a.ts", text, new Set([2]))).toMatchObject([
      { file: "a.ts", line: 2, was: "second();" },
    ]);
  });

  it("asks about the side that changed, not the one beside it", () => {
    const text = "const x = a &&\n  b;";
    expect(edits(text, new Set([2]))).toEqual([["without the right side", "const x = (a);"]]);
  });

  it("reads the names a file exports", () => {
    const text =
      "export const a = 1, b = 2;\nexport function c() {}\nconst d = 3;\nclass E {}\nexport class F {}";
    expect(exportedNames("a.ts", text)).toEqual(["a", "b", "c", "F"]);
  });
});

describe("the changed lines of a diff", () => {
  it("counts the lines of each file as the checkout holds them", () => {
    const diff = [
      ...["--- a/a.ts", "+++ b/a.ts", "@@ -1,2 +1 @@ f", "-x", "-y", "+z"],
      ...["@@ -9,0 +8,2 @@", "+p", "+q", "--- a/b.ts", "+++ b/b.ts", "@@ -4 +3,0 @@", "-r"],
    ].join("\n");
    const lines = linesOfDiff(diff);
    expect([...lines].map(([path, set]) => [path, [...set]])).toEqual([
      ["a.ts", [1, 8, 9]],
      ["b.ts", []],
    ]);
  });

  it("does not read a changed line as a file name", () => {
    const diff = ["+++ b/a.ts", "@@ -1 +1,2 @@", "--- a/no.ts", "+++ b/no.ts", "+x"].join("\n");
    expect([...linesOfDiff(diff).keys()]).toEqual(["a.ts"]);
  });
});

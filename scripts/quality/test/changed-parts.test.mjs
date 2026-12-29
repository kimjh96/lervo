import { describe, expect, it } from "vitest";

import { linesOfDiff } from "../lib/changed-lines.mjs";
import { changedParts, exportedNames, isProgram, withoutPart } from "../lib/changed-parts.mjs";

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

  it("takes the only member of a list with the comma after it", () => {
    for (const [from, to] of [
      ["const x = [a,];", "const x = [];"],
      ["const x = { a, };", "const x = {  };"],
      ["const x = [a, b,];", "const x = [b,];"],
    ])
      expect(edits(from)[0][1]).toBe(to);
    expect(edits("const x = [a, b,];")[1][1]).toBe("const x = [a,];");
  });

  it("knows a text that is no program, in each kind of file", () => {
    expect(isProgram("a.ts", "const x: number = f({ });")).toBe(true);
    expect(isProgram("a.ts", "const x = <Y>z;")).toBe(true);
    expect(isProgram("a.tsx", "const x: Y = <A b={1} />;")).toBe(true);
    expect(isProgram("a.mjs", "export const x = await f();")).toBe(true);
    for (const name of ["a.ts", "a.tsx", "a.mjs"])
      expect(isProgram(name, "const x = f({ , });")).toBe(false);
  });

  it("unsets an argument that is a value, and takes a call off what it was called on", () => {
    expect(edits("const x = list.map(a, () => b);")).toEqual([
      ["argument unset", "const x = list.map(undefined, () => b);"],
      ["call left out", "const x = list;"],
    ]);
    expect(edits("list.push(undefined);").map(([how]) => how)).toEqual(["left out"]);
  });

  it("reads the markup of a file that may hold it", () => {
    const text = "const x = <a>{b && c}</a>;";
    const parts = changedParts("a.tsx", text, all(text));
    expect(parts.map((part) => withoutPart(text, part))).toEqual([
      "const x = <a>{(b)}</a>;",
      "const x = <a>{(c)}</a>;",
    ]);
    const cast = "const x = <T>(b && c);";
    expect(edits(cast).map(([, left]) => left)).toEqual([
      "const x = <T>((b));",
      "const x = <T>((c));",
    ]);
  });

  it("leaves types, imports, and unchanged lines alone", () => {
    expect(edits('import a from "a";\ntype B = [1, 2];\ninterface C { d: [1] }')).toEqual([]);
    const text = "first();\nsecond();\nthird();";
    expect(changedParts("a.ts", text, new Set([2]))).toMatchObject([
      { file: "a.ts", line: 2, was: "second();" },
    ]);
  });

  it("asks about the side that changed, not the one beside it", () => {
    const sides = "const x = a &&\n  b;";
    expect(edits(sides, new Set([1]))).toEqual([["without the left side", "const x = (b);"]]);
    expect(edits(sides, new Set([2]))).toEqual([["without the right side", "const x = (a);"]]);
    const choice = "const x = a\n  ? b\n  : c;";
    expect(edits(choice, new Set([1])).map(([how]) => how)).toEqual([
      "always the first",
      "always the second",
    ]);
    expect(edits(choice, new Set([2, 3]))).toEqual([]);
    const call = "const x = list\n  .map();";
    expect(edits(call, new Set([1]))).toEqual([]);
    expect(edits(call, new Set([2]))).toEqual([["call left out", "const x = list;"]]);
    const list = "const x = [\n  a,\n  b,\n];";
    expect(changedParts("a.ts", list, new Set([3]))).toEqual([
      { file: "a.ts", line: 3, start: 15, end: 20, to: "", how: "element left out", was: "b" },
    ]);
  });

  it("leaves a return with a value to its parts, and takes out an only member", () => {
    expect(edits("function f() { return a; }")).toEqual([]);
    expect(edits("const x = [a];")).toEqual([["element left out", "const x = [];"]]);
  });

  it("reads an element of a view, and the call a class extends", () => {
    const view = "const x = <A b={!c} />;";
    expect(changedParts("a.tsx", view, all(view)).map(({ how }) => how)).toEqual([
      "without the not",
    ]);
    expect(edits("class A extends mixed(b) {}").map(([how]) => how)).toEqual(["argument unset"]);
  });

  it("shows a part on one line, and no more of it than fits", () => {
    const was = (text) => changedParts("a.ts", text, all(text))[0].was;
    expect(was("save(\n  () => 1,\n);")).toBe("save( () => 1, );");
    expect(was(`save("${"x".repeat(200)}");`)).toBe(`save("${"x".repeat(114)}`);
  });

  it("reads the names a file exports", () => {
    const text =
      "export const a = 1, b = 2;\nexport function c() {}\nconst d = 3;\nclass E {}\nexport class F {}";
    expect(exportedNames("a.ts", text)).toEqual(["a", "b", "c", "F"]);
    const unnamed = "export default function () {}\nexport const { a } = b;\nfirst();";
    expect(exportedNames("a.ts", unnamed)).toEqual([]);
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
    const noNewline = String.raw`\ No newline at end of file`;
    for (const hunk of [
      ["@@ -1 +1,2 @@", "--- a/no.ts", "+++ b/no.ts", "+x"],
      ["@@ -1,3 +1 @@", "-x", "-y", "-z", "+++ b/no.ts"],
      ["@@ -1 +1 @@", "-x", noNewline, "+++ b/no.ts", noNewline],
    ])
      expect([...linesOfDiff(["+++ b/a.ts", ...hunk].join("\n")).keys()]).toEqual(["a.ts"]);
  });
});

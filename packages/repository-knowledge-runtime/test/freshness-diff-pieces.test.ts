import { describe, expect, it } from "vitest";

import { freshnessDiffPieces } from "../src/freshness-diff-pieces.js";

const HEADER = [
  "diff --git a/src/a.ts b/src/a.ts",
  "index 1111111..2222222 100644",
  "--- a/src/a.ts",
  "+++ b/src/a.ts",
];

/** The lines of a text, one-based, as a diff numbers them. */
const linesOf = (text: string) => text.split("\n").slice(0, -1);

/**
 * Applies the pieces in order to `old`, the way `git apply` reads each hunk: its old side must
 * match the text at its old line as earlier pieces left it, numbered by its new side.
 */
function apply(old: string, pieces: readonly string[]): string {
  let text = linesOf(old);
  for (const piece of pieces) {
    expect(piece.startsWith(`${HEADER.join("\n")}\n@@ `)).toBe(true);
    const lines = linesOf(piece).slice(HEADER.length);
    for (let index = 0; index < lines.length;) {
      const [, oldStart, oldCount, newStart, newCount] = /^@@ -(\d+),(\d+) \+(\d+),(\d+) @@/u
        .exec(lines[index]!)!
        .map(Number);
      const body: string[] = [];
      for (index += 1; index < lines.length && !lines[index]!.startsWith("@@ "); index += 1)
        body.push(lines[index]!);
      const before = body.filter((line) => !line.startsWith("+")).map((line) => line.slice(1));
      const after = body.filter((line) => !line.startsWith("-")).map((line) => line.slice(1));
      expect([before.length, after.length]).toEqual([oldCount, newCount]);
      // Earlier pieces already applied, so a hunk's new side is where its lines now start.
      const at = (newCount === 0 ? newStart! + 1 : newStart!) - 1;
      expect(at).toBe(
        (oldCount === 0 ? oldStart! + 1 : oldStart!) - 1 + text.length - linesOf(old).length,
      );
      expect(text.slice(at, at + before.length)).toEqual(before);
      text = [...text.slice(0, at), ...after, ...text.slice(at + before.length)];
    }
  }
  return `${text.join("\n")}\n`;
}

const values = (count: number, changed: (index: number) => boolean) =>
  `${Array.from({ length: count }, (_, i) => `const v${i} = ${changed(i) ? 2 : 1};`).join("\n")}\n`;

/** A diff of `old` to `next` with three lines of context, as `git diff` writes it. */
function unified(old: string, next: string): string {
  const a = linesOf(old);
  const b = linesOf(next);
  expect(a).toHaveLength(b.length);
  const changed = a.map((line, i) => line !== b[i]);
  const hunks: string[] = [];
  for (let i = 0; i < a.length;) {
    if (!changed[i]) {
      i += 1;
      continue;
    }
    const start = Math.max(0, i - 3);
    let end = i;
    while (end < a.length && changed.slice(end, end + 7).some(Boolean)) end += 1;
    while (end < a.length && changed[end]) end += 1;
    end = Math.min(a.length, end + 3);
    const body: string[] = [];
    for (let j = start; j < end;) {
      if (!changed[j]) {
        body.push(` ${a[j]}`);
        j += 1;
        continue;
      }
      let k = j;
      while (k < end && changed[k]) k += 1;
      body.push(...a.slice(j, k).map((line) => `-${line}`), ...b.slice(j, k).map((l) => `+${l}`));
      j = k;
    }
    hunks.push(`@@ -${start + 1},${end - start} +${start + 1},${end - start} @@`, ...body);
    i = end;
  }
  return `${[...HEADER, ...hunks].join("\n")}\n`;
}

const within = (bytes: number) => (piece: string) => Buffer.byteLength(piece) <= bytes;

describe("freshness diff pieces", () => {
  it("keeps whole hunks together while they fit, each piece a diff of the same file", () => {
    const old = values(60, () => false);
    const next = values(60, (i) => i % 20 === 0);
    const diff = unified(old, next);
    expect(diff.match(/^@@ /gmu)).toHaveLength(3);
    // The whole diff fits: one piece, the diff itself.
    expect(freshnessDiffPieces(diff, within(diff.length))).toEqual([diff]);
    // Room for two hunks beside the header, not three.
    const pieces = freshnessDiffPieces(diff, within(diff.length - 100))!;
    expect(pieces.map((piece) => piece.match(/^@@ /gmu)!.length)).toEqual([2, 1]);
    expect(apply(old, pieces)).toBe(next);
  });

  it("cuts a hunk over the bound between rows, each removal beside its addition", () => {
    const old = values(200, () => false);
    const next = values(200, (i) => i >= 10 && i < 190);
    const diff = unified(old, next);
    expect(diff.match(/^@@ /gmu)).toHaveLength(1);
    const pieces = freshnessDiffPieces(diff, within(1_200))!;
    expect(pieces.length).toBeGreaterThanOrEqual(4);
    for (const piece of pieces) {
      expect(Buffer.byteLength(piece)).toBeLessThanOrEqual(1_200);
      const removed = piece.split("\n").filter((line) => /^-const/u.test(line));
      const added = piece.split("\n").filter((line) => /^\+const/u.test(line));
      expect(added.map((line) => `-${line.slice(1).replace("= 2", "= 1")}`)).toEqual(removed);
    }
    expect(apply(old, pieces)).toBe(next);
  });

  it("cuts a change of unequal sides, and keeps a no-newline marker with its line", () => {
    const old = "a\nb\nc\nd\ne\nf\n";
    const diff = [
      ...HEADER,
      "@@ -1,6 +1,3 @@",
      "-a",
      "-b",
      "-c",
      "-d",
      "+x",
      " e",
      "-f",
      "+y",
      "\\ No newline at end of file",
    ].join("\n");
    const pieces = freshnessDiffPieces(`${diff}\n`, within(HEADER.join("\n").length + 60))!;
    expect(pieces.length).toBeGreaterThanOrEqual(2);
    expect(pieces.join("")).toContain("+y\n\\ No newline at end of file\n");
    // The marker never starts a piece's body, and the pieces rebuild the new text.
    for (const piece of pieces) expect(piece).not.toMatch(/@@\n\\/u);
    expect(
      apply(
        old,
        pieces.map((piece) => piece.replace("\\ No newline at end of file\n", "")),
      ),
    ).toBe("x\ne\ny\n");
  });

  it("writes a side that covers no line at the line before it, as git does", () => {
    const added = [...HEADER, "@@ -0,0 +1,4 @@", "+a", "+b", "+c", "+d"].join("\n");
    // Room for two added lines beside the header, not four.
    const pieces = freshnessDiffPieces(`${added}\n`, within(HEADER.join("\n").length + 24))!;
    expect(pieces.map((piece) => piece.split("\n")[HEADER.length])).toEqual([
      "@@ -0,0 +1,2 @@",
      "@@ -0,0 +3,2 @@",
    ]);
    expect(apply("", pieces)).toBe("a\nb\nc\nd\n");
  });

  it("returns null for a diff without hunks, and for a row that does not fit alone", () => {
    const binary = `${HEADER[0]}\nindex 1111111..2222222 100644\nBinary files a/x and b/x differ\n`;
    expect(freshnessDiffPieces(binary, () => true)).toBeNull();
    expect(freshnessDiffPieces("not a diff\n", () => true)).toBeNull();
    const diff = unified(
      values(10, () => false),
      values(10, (i) => i === 5),
    );
    expect(freshnessDiffPieces(diff, within(HEADER.join("\n").length + 10))).toBeNull();
  });
});

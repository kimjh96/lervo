import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { freshnessDiffPieces } from "../src/freshness-diff-pieces.js";

const HEADER = [
  "diff --git a/src/a.ts b/src/a.ts",
  "index 1111111..2222222 100644",
  "--- a/src/a.ts",
  "+++ b/src/a.ts",
];

/** The lines of a text, one-based, as a diff numbers them; a last line may lack its newline. */
const linesOf = (text: string) =>
  text === "" ? [] : (text.endsWith("\n") ? text.slice(0, -1) : text).split("\n");

interface PieceHunk {
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  body: string[];
}

/** The hunks of `piece` after `header`; git omits a count of one. */
function hunksOf(piece: string, header: readonly string[]): PieceHunk[] {
  const lines = linesOf(piece);
  expect(lines.slice(0, header.length)).toEqual(header);
  const hunks: PieceHunk[] = [];
  for (const line of lines.slice(header.length)) {
    const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/u.exec(line);
    if (match !== null) {
      const [, oldStart, oldCount, newStart, newCount] = match;
      hunks.push({
        oldStart: Number(oldStart),
        oldCount: Number(oldCount ?? 1),
        newStart: Number(newStart),
        newCount: Number(newCount ?? 1),
        body: [],
      });
      continue;
    }
    expect(hunks.length, piece).toBeGreaterThan(0);
    // A no-newline marker never starts a hunk: it belongs to the line before it.
    if (line.startsWith("\\")) expect(hunks.at(-1)!.body.length, piece).toBeGreaterThan(0);
    hunks.at(-1)!.body.push(line);
  }
  return hunks;
}

/** The zero-based index a side starts at: git names the line before a side that covers none. */
const startIndex = (start: number, count: number) => (count === 0 ? start : start - 1);

/**
 * ADR-0790: each piece is the file header and hunks that keep the whole diff's line numbers. Every
 * hunk's old side is the old file's lines at its old start and its new side the new file's lines at
 * its new start, and together the pieces carry every line of the whole diff once, in order. The
 * pieces are not patches applied one after another: a later piece's old side does not count what an
 * earlier piece added or removed.
 */
function expectPieces(old: string, next: string, diff: string, pieces: readonly string[]): void {
  const diffLines = linesOf(diff);
  const header = diffLines.slice(
    0,
    diffLines.findIndex((line) => line.startsWith("@@ ")),
  );
  const [oldLines, newLines] = [linesOf(old), linesOf(next)];
  const carried: string[] = [];
  for (const piece of pieces)
    for (const hunk of hunksOf(piece, header)) {
      const body = hunk.body.filter((line) => !line.startsWith("\\"));
      const before = body.filter((line) => !line.startsWith("+")).map((line) => line.slice(1));
      const after = body.filter((line) => !line.startsWith("-")).map((line) => line.slice(1));
      expect([before.length, after.length], piece).toEqual([hunk.oldCount, hunk.newCount]);
      const oldAt = startIndex(hunk.oldStart, hunk.oldCount);
      const newAt = startIndex(hunk.newStart, hunk.newCount);
      expect(oldLines.slice(oldAt, oldAt + hunk.oldCount), piece).toEqual(before);
      expect(newLines.slice(newAt, newAt + hunk.newCount), piece).toEqual(after);
      carried.push(...hunk.body);
    }
  const whole = hunksOf(diff, header).flatMap((hunk) => hunk.body);
  for (const kind of ["-", "+", " ", "\\"])
    expect(carried.filter((line) => line.startsWith(kind))).toEqual(
      whole.filter((line) => line.startsWith(kind)),
    );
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
    expectPieces(old, next, diff, pieces);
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
    expectPieces(old, next, diff, pieces);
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
    // The marker never starts a piece's body, and each hunk sits at its lines of either file.
    for (const piece of pieces) expect(piece).not.toMatch(/@@\n\\/u);
    expectPieces(old, "x\ne\ny", `${diff}\n`, pieces);
  });

  it("writes a side that covers no line at the line before it, as git does", () => {
    const added = [...HEADER, "@@ -0,0 +1,4 @@", "+a", "+b", "+c", "+d"].join("\n");
    // Room for two added lines beside the header, not four.
    const pieces = freshnessDiffPieces(`${added}\n`, within(HEADER.join("\n").length + 24))!;
    // Both pieces count the old side from the old file, which is empty: they are not applied in
    // order, and the second names the new lines 3 and 4 where the whole diff has them.
    expect(pieces.map((piece) => piece.split("\n")[HEADER.length])).toEqual([
      "@@ -0,0 +1,2 @@",
      "@@ -0,0 +3,2 @@",
    ]);
    expectPieces("", "a\nb\nc\nd\n", `${added}\n`, pieces);
  });

  it("keeps what follows a hunk header on every piece cut from that hunk", () => {
    const old = values(40, () => false);
    const next = values(40, (i) => i >= 5 && i < 35);
    const diff = unified(old, next).replace(/^(@@ [^@]+ @@)$/mu, "$1 function values() {");
    const pieces = freshnessDiffPieces(diff, within(600))!;
    expect(pieces.length).toBeGreaterThanOrEqual(3);
    for (const piece of pieces)
      expect(piece.split("\n")[HEADER.length]).toMatch(
        /^@@ -\d+,\d+ \+\d+,\d+ @@ function values\(\) \{$/u,
      );
    expectPieces(old, next, diff, pieces);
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

describe("freshness diff pieces of real git diffs", () => {
  /** A fixed linear congruential sequence, so a failure names its round. */
  let seed = 1552;
  const random = () => {
    seed = (seed * 1_103_515_245 + 12_345) & 0x7f_ff_ff_ff;
    return seed / 0x7f_ff_ff_ff;
  };
  const pick = <T>(items: readonly T[]) => items[Math.floor(random() * items.length)]!;
  const WORDS = ["alpha", "function f() {", "}", "", "  return x;", "-- dash", "++ plus", "\\ x"];
  const textOf = (lines: readonly string[], newline: boolean) =>
    lines.length === 0 ? "" : `${lines.join("\n")}${newline ? "\n" : ""}`;
  /** `old` with lines removed, changed, and inserted at random. */
  function edited(old: readonly string[]): string[] {
    const next: string[] = random() < 0.15 ? ["head line"] : [];
    for (const line of old) {
      const roll = random();
      if (roll >= 0.1) next.push(roll < 0.2 ? `${line} changed` : line);
      if (random() < 0.08)
        for (let count = Math.ceil(random() * 4), j = 0; j < count; j += 1)
          next.push(`${pick(WORDS)} new${j}`);
    }
    return next;
  }

  it(
    "keeps every hunk of every piece at its lines of the old and new file",
    { timeout: 60_000 },
    () => {
      const directory = mkdtempSync(join(tmpdir(), "lervo-diff-pieces-"));
      const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
      let cut = 0;
      try {
        for (let round = 0; round < 400; round += 1) {
          const oldLines = Array.from(
            { length: Math.floor(random() * 60) },
            (_, i) => `${pick(WORDS)} ${i}`,
          );
          const old = textOf(oldLines, random() < 0.85);
          const next = textOf(edited(oldLines), random() < 0.85);
          if (old === next) continue;
          writeFileSync(join(directory, "a"), old);
          writeFileSync(join(directory, "b"), next);
          const context = pick([0, 1, 3]);
          const git = spawnSync(
            "git",
            ["diff", "--no-index", "--no-color", "--no-ext-diff", `-U${context}`, "--", "a", "b"],
            { cwd: directory, encoding: "utf8", env },
          );
          expect(git.status, git.stderr).toBe(1);
          const diff = git.stdout;
          const bound = Math.floor(diff.indexOf("\n@@ ") + 30 + random() * diff.length);
          const pieces = freshnessDiffPieces(diff, within(bound));
          if (pieces === null) continue;
          if (pieces.length > 1) cut += 1;
          for (const piece of pieces) expect(Buffer.byteLength(piece)).toBeLessThanOrEqual(bound);
          expectPieces(old, next, diff, pieces);
        }
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
      // Most rounds cut the diff, so the oracle reads pieces, not whole diffs.
      expect(cut).toBeGreaterThan(200);
    },
  );
});

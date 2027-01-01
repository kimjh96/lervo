// ADR-1218: what a question is told of a changed file that one request cannot carry whole.
import { describe, expect, it } from "vitest";

import { enclosingLines } from "../src/freshness-enclosing-lines.js";
import { freshnessFileListing, freshnessFileListingText } from "../src/freshness-file-listing.js";
import { parseDiff } from "../src/freshness-unified-diff.js";

/** What one reviewer of a correction gets of an evidence item. */
const REVIEWER_EXCERPT_BYTES = 6 * 1_024;
const PATH = "packages/kit/src/limits.ts";

/** The diff of `after` against `before`, line by line, three unchanged lines around each change. */
function diffOf(before: readonly string[], after: readonly string[]): string {
  const changed = before.flatMap((line, index) => (line === after[index] ? [] : [index]));
  const runs: Array<[number, number]> = [];
  for (const index of changed) {
    const [from, to] = [Math.max(0, index - 3), Math.min(before.length, index + 4)];
    const last = runs.at(-1);
    if (last !== undefined && from <= last[1]) last[1] = to;
    else runs.push([from, to]);
  }
  return [
    `diff --git a/${PATH} b/${PATH}`,
    "index 1111111..2222222 100644",
    `--- a/${PATH}`,
    `+++ b/${PATH}`,
    ...runs.flatMap(([from, to]) => [
      `@@ -${from + 1},${to - from} +${from + 1},${to - from} @@`,
      ...Array.from({ length: to - from }, (_, at) => from + at).flatMap((index) =>
        before[index] === after[index]
          ? [` ${before[index]}`]
          : [`-${before[index]}`, `+${after[index]}`],
      ),
    ]),
    "",
  ].join("\n");
}

/** An object of `count` entries, whose every value changes on a line that names nothing. */
const entries = (count: number, value: (index: number) => number) => [
  "export const limits = {",
  ...Array.from({ length: count }, (_, index) => [
    `  entry${index}: {`,
    "    first: true,",
    "    second: true,",
    "    third: true,",
    "    fourth: true,",
    `    value: ${value(index)},`,
    "  },",
  ]).flat(),
  "};",
];

const listed = (
  before: readonly string[],
  after: readonly string[],
  terms: { names?: string[]; nearWords?: string[]; otherWords?: string[] },
  lacked = "",
) =>
  freshnessFileListing({
    diff: diffOf(before, after),
    path: PATH,
    text: after.join("\n"),
    terms: { names: [], nearWords: [], otherWords: [], ...terms },
    lacked,
  })!;

describe("the list of a large changed file", () => {
  const before = entries(400, () => 1);
  const after = entries(400, (index) => index + 2);

  it("shows the value under a name that stands on no changed line", () => {
    const listing = listed(before, after, { names: ["entry317"] });
    expect(listing.changed).toBe(400);
    expect(listing.shown).toContain("+    value: 319,");
    expect(listing.shown).toContain("entry317: {");
    expect(listing.partly).toBeUndefined();
    expect(listing.unread).toBeGreaterThan(0);
  });

  it("names each name of the document whose changed places it does not all show", () => {
    const listing = listed(before, after, { names: ["value", "entry5", "absent"] });
    expect(listing.partly).toEqual([{ name: "value", changed: 400, unread: listing.unread }]);
    expect(listing.partlyMore).toBeUndefined();
    // The name with the fewest places goes first, so a common one does not push it out.
    expect(listing.shown).toContain("+    value: 7,");
  });

  it("counts the names it has no room to tell", () => {
    const wide = (value: number) =>
      Array.from({ length: 300 }, (_, index) => [
        `w${index}_${"x".repeat(5_000)} = ${value};`,
        "",
      ]).flat();
    const names = Array.from({ length: 300 }, (_, index) => `w${index}`);
    const listing = listed(wide(1), wide(2), { names });
    expect(listing).toMatchObject({ changed: 300, unread: 300, shown: "" });
    // `w1` is no part of `w10`, so each name has the one place that is its own.
    expect(listing.partly!.every(({ changed }) => changed === 1)).toBe(true);
    expect(listing.partly!.length + listing.partlyMore!).toBe(300);
  });

  it("shows first what an earlier answer said it lacked", () => {
    const names = Array.from({ length: 300 }, (_, index) => `entry${index}`);
    expect(listed(before, after, { names }).shown).not.toContain("entry299: {");
    const again = listed(before, after, { names }, "No shown place tells `entry299`.");
    expect(again.shown).toContain("entry299: {");
  });

  it("counts a changed line beside a shown one as not shown", () => {
    const many = (value: number) =>
      Array.from({ length: 900 }, (_, index) => [`const near${index} = ${value};`, ""]).flat();
    const listing = listed(many(1), many(2), { names: ["near450"] });
    expect(listing.shown).toContain("+const near450 = 2;");
    expect(listing.shown).not.toContain("near449");
    expect(listing.unread).toBe(899);
  });

  it("says in the reviewer's excerpt all that the list says", () => {
    const still = Array.from({ length: 200 }, (_, index) => [`still${index}: true`, ""]).flat();
    const names = [
      "value",
      ...Array.from({ length: 300 }, (_, index) => `entry${index}`),
      ...Array.from({ length: 200 }, (_, index) => `still${index}`),
    ];
    const listing = listed([...before, "", ...still], [...after, "", ...still], { names });
    const text = freshnessFileListingText(PATH, listing);
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(REVIEWER_EXCERPT_BYTES);
    expect(text).toContain(`${listing.unread} of the 400 changed places`);
    for (const { name, unread, changed } of listing.partly!)
      expect(text).toContain(`${name}: ${unread} of ${changed} not shown`);
    expect(text).toContain(`${listing.partlyMore} more such names`);
    expect(listing.standing!.length + listing.standingMore!).toBe(200);
    for (const { name, text: lines } of listing.standing!)
      expect(text).toContain(`\n${name}:\n${lines}`);
    expect(text).toContain(`${listing.standingMore} more such names`);
    expect(text).toContain(listing.shown);
    // What is shown is a diff that reads like any other.
    expect(parseDiff(listing.shown)).toHaveLength(1);
  });

  it("tells nothing of a change that is not one file's lines", () => {
    const terms = { names: [], nearWords: [], otherWords: [] };
    expect(
      freshnessFileListing({
        diff: "Binary files differ",
        path: PATH,
        text: "",
        terms,
        lacked: "",
      }),
    ).toBeNull();
  });
});

describe("a name and the value that belongs to it", () => {
  /** 400 entries whose every value changes, in the shape that `entry` writes. */
  const shaped = (entry: (index: number, value: number, after: boolean) => string[]) => {
    const all = (after: boolean) =>
      Array.from({ length: 400 }, (_, index) =>
        entry(index, after ? 2_000 + index : 1_000 + index, after),
      ).flat();
    return listed(all(false), all(true), { names: ["item-317"] });
  };

  it.each<[string, Parameters<typeof shaped>[0]]>([
    [
      "in an object that has both",
      (at, value) => [
        ...["  {", `    id: "item-${at}",`, "    a: 1,", "    b: 2,", "    c: 3,", "    d: 4,"],
        ...[`    limit: ${value},`, "  },"],
      ],
    ],
    [
      "in a list item that ends with the name",
      (at, value) => [`- limit: ${value}`, "  a: 1", "  b: 2", "  c: 3", `  name: item-${at}`],
    ],
    ["in a table", (at, value) => [`[item-${at}]`, "a = 1", "b = 2", "c = 3", `d = ${value}`, ""]],
    [
      "below a comment",
      (at, value) => [
        ...["/**", ` * item-${at}: how many.`, " * One.", " * Two.", " * Three.", " */"],
        ...[`const LIMIT_${at} = ${value};`, ""],
      ],
    ],
    [
      "in a paragraph",
      (at, value) => [`The item-${at} reads`, "one", "two", "three", `and waits ${value}.`, ""],
    ],
    [
      "in a call over several lines",
      (at, value) => ["add(", `  "item-${at}",`, "  1,", "  2,", "  3,", `  ${value},`, ");"],
    ],
    [
      "below a line of the name that changed too",
      (at, value, after) => [
        ...["  {", `    id: "item-${at}", kind: "${after ? "open" : "plain"}",`],
        ...[`    limit: ${value},`, "  },"],
      ],
    ],
  ])("are shown together %s", (_, entry) => {
    const listing = shaped(entry);
    const lines = listing.shown.split("\n");
    const value = lines.findIndex((line) => line.startsWith("+") && line.includes("2317"));
    expect(value).toBeGreaterThan(0);
    // The name stands in the same piece, or its header tells the line.
    const header = lines.findLastIndex((line, at) => at < value && line.startsWith("@@"));
    const end = lines.findIndex((line, at) => at > value && line.startsWith("@@"));
    expect(lines.slice(header, end === -1 ? undefined : end).join("\n")).toContain("item-317");
    expect(listing.partly).toBeUndefined();
    expect(listing.standing).toBeUndefined();
  });

  it("are read where they stand when no changed place was found for the name", () => {
    // The closing line of the signature ends what belongs to the name, and the body changed.
    const route = (value: number, padding: number) => [
      "/** One of the routes. */",
      ...["export function route317(", "  caller: string,", "  path: string,", "): boolean {"],
      ...Array.from({ length: padding }, () => "  still();"),
      ...[`  const limit = ${value};`, "  return sent(caller, path) < limit;", "}"],
    ];
    const near = listed(route(87, 0), route(74, 0), { names: ["route317"] });
    expect(near.standing).toEqual([
      {
        ...{ name: "route317", lines: 1 },
        text: [
          ...[
            "1| /** One of the routes. */",
            "2| export function route317(",
            "3|   caller: string,",
          ],
          ...["4|   path: string,", "5| ): boolean {", "6|   const limit = 74;"],
          ...["7|   return sent(caller, path) < limit;", "8| }"],
        ].join("\n"),
      },
    ]);
    // Farther away the lines do not have the value, and nothing says that it did not change.
    const far = listed(route(87, 9), route(74, 9), { names: ["route317", "absent-1"] });
    const text = freshnessFileListingText(PATH, far);
    expect(text).toContain("2| export function route317(");
    expect(text).not.toContain("74");
    expect(text).toContain("1 of the 1 changed places of this file are not shown.");
    expect(text).not.toMatch(/unchanged|absent-1/u);
  });

  it("are told for the line that says most of what the document says", () => {
    const file = (value: number) => [
      ...["import { patience } from './kit';", ...Array.from({ length: 20 }, () => "")],
      ...["// A caller is given up after this many seconds.", "const patience = 60;"],
      ...[...Array.from({ length: 20 }, () => ""), `const other = ${value};`],
    ];
    const terms = { names: ["patience"], nearWords: ["caller", "seconds"] };
    expect(listed(file(1), file(2), terms).standing).toMatchObject([
      { name: "patience", lines: 2, text: expect.stringContaining("23| const patience = 60;") },
    ]);
  });

  it("are not counted as belonging together in a list longer than what is followed", () => {
    const peers = (value: number) => [
      ...["names = [", "  item-317,", ...Array.from({ length: 60 }, (_, at) => `  other${at},`)],
      ...[`  ${value},`, "]"],
    ];
    const listing = listed(peers(1), peers(2), { names: ["item-317"] });
    expect(listing).toMatchObject({ unread: 1, standing: [{ name: "item-317" }] });
    expect(listing.partly).toBeUndefined();
  });
});

describe("the lines a changed line stands below", () => {
  it("are those of less indent above it, the outermost first", () => {
    const text = ["a:", "  b:", "    c: 1", "  d:", "", "    e: 2"].join("\n");
    expect(enclosingLines("x.yaml", text)("    e: 2", 6)).toEqual(["a:", "  d:"]);
  });

  it("are a Markdown line's headings", () => {
    const text = ["# One", "text", "## Two", "text", "## Three", "last"].join("\n");
    expect(enclosingLines("x.md", text)("last", 6)).toEqual(["# One", "## Three"]);
  });
});

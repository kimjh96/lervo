import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  answerSources,
  checkoutText,
  placeSource,
  textAround,
} from "../src/written-answer-sources.js";

let base = "";
let root = "";
beforeEach(async () => {
  base = await mkdtemp(resolve(tmpdir(), "lervo-answer-sources-"));
  root = resolve(base, "checkout");
  await mkdir(root);
  await writeFile(resolve(base, "private.md"), "private");
  await writeFile(resolve(root, "a.md"), "inside");
});
afterEach(() => rm(base, { recursive: true, force: true }));

describe("the files a review of an answer is given (ADR-1020)", () => {
  it("are read only inside the checkout, a link out of it included", async () => {
    await symlink(resolve(base, "private.md"), resolve(root, "link.md"));
    expect(await checkoutText(root, "a.md")).toBe("inside");
    for (const path of ["../private.md", resolve(base, "private.md"), "link.md", ".", "none.md"])
      expect(await checkoutText(root, path), path).toBeNull();
  });

  it("name every document and shown file that was not given", async () => {
    await writeFile(resolve(root, "long.md"), "x".repeat(12_001));
    const read = await answerSources(
      root,
      ["a.md", "none.md", "long.md", "a.md"],
      ["../private.md"],
    );
    expect(read.documents.map(({ path, cut }) => [path, cut])).toEqual([
      ["a.md", false],
      ["long.md", true],
    ]);
    expect(read.shown).toEqual([]);
    expect([...read.notRead].sort()).toEqual(["../private.md", "a.md", "none.md"]);
  });

  it("show a long file's start and the text around each place of the quote, and say it is cut", () => {
    const filler = "-".repeat(40_000);
    const text = `import a;${filler}<one wait(500) one>${filler}<two wait(500) two>${filler}`;
    const source = placeSource("a.ts", text, "wait(500)");
    expect(source.cut).toBe(true);
    expect(source.text.startsWith("import a;")).toBe(true);
    expect(source.text).toContain("<one wait(500) one>");
    expect(source.text).toContain("<two wait(500) two>");
    expect(source.text.match(/\[…\]/gu)).toHaveLength(3);
    expect(source.text.length).toBeLessThan(24_100);
    expect(placeSource("a.ts", "wait(500)", "wait(500)")).toEqual({
      path: "a.ts",
      text: "wait(500)",
      cut: false,
    });
  });

  it("show where the quote stood in a long file that no longer holds it", () => {
    const filler = Array.from({ length: 4_000 }, (_, line) => `const a${line} = ${line};`);
    const file = (line: string) =>
      ["import a;", ...filler.slice(0, 3_000), "{", line, "}", ...filler.slice(3_000)].join("\n");
    const written = file("wait(500);");
    const moved = file("wait(SETTLE_MS);");
    const source = placeSource("a.ts", moved, "wait(500);", written);
    expect(source.cut).toBe(true);
    expect(source.text).toContain("wait(SETTLE_MS);");
    expect(source.text.length).toBeLessThan(24_100);
    // Nothing tells the place: the file as it was written is not known, or shares no line with it.
    for (const before of [null, "wait(500);"])
      expect(placeSource("a.ts", moved, "wait(500);", before).text).not.toContain("SETTLE_MS");
  });

  it("find the place by the line after it where the lines before it changed too", () => {
    const filler = Array.from({ length: 4_000 }, (_, line) => `const a${line} = ${line};`);
    const written = ["old();", "wait(500);", "after();", ...filler].join("\n");
    const moved = [
      ...filler.map((line) => line.replaceAll("a", "b")),
      "wait(SETTLE_MS);",
      "after();",
    ];
    const { text } = placeSource("a.ts", moved.join("\n"), "wait(500);", written);
    expect(text).toContain("wait(SETTLE_MS);");
  });

  it("show the text around a place as it was written, or the start where it is not", () => {
    const text = `${"-".repeat(5_000)}<wait(500)>${"-".repeat(5_000)}`;
    expect(textAround(text, "wait(500)")).toContain("<wait(500)>");
    expect(textAround(text, "wait(500)")).toHaveLength(3_000);
    expect(textAround("start(); end();", "wait(500)")).toBe("start(); end();");
  });

  it("keep the quote whole where it stands in very many places", () => {
    const quote = `wait(${"5".repeat(200)})`;
    const { text } = placeSource("a.ts", `${"-".repeat(500)}${quote}\n`.repeat(400), quote);
    expect(text.split(quote).length - 1).toBeGreaterThanOrEqual(8);
    expect(text.length).toBeLessThan(24_200);
  });
});

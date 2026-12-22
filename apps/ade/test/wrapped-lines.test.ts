import { describe, expect, it } from "vitest";

import { widestWord, wrappedLines } from "../src/features/conversation/view/wrapped-lines";

/** Every character 10 px wide. */
const width = (text: string) => text.length * 10;
const lines = (text: string, widthPx: number) =>
  wrappedLines([{ text, face: "body" }], widthPx, width);
/** What a line keeps whole, read in WebKit from a box 1 px wide: the widest part of `text`. */
const widest = (text: string) => widestWord([{ text, face: "body" }], width) / 10;

describe("wrappedLines", () => {
  it("moves a word that does not fit to the next line, and lets spaces hang", () => {
    expect(lines("aaa bbb", 70)).toBe(1);
    expect(lines("aaa bbb", 60)).toBe(2);
    expect(lines("aaa   ", 30)).toBe(1);
    expect(lines("", 30)).toBe(1);
  });

  it("breaks a word longer than a line anywhere, on a line of its own", () => {
    expect(lines("a".repeat(25), 100)).toBe(3);
    expect(lines(`a ${"b".repeat(25)}`, 100)).toBe(4);
  });

  it("keeps a word whole across faces, with the room inline code keeps", () => {
    const code = { text: "bb", face: "code", sidePx: 4 } as const;
    const runs = [{ text: "aa", face: "body" }, code, { text: ".", face: "body" }] as const;
    expect(widestWord(runs, width)).toBe(20 + 28 + 10);
  });
});

describe("where a line may break", () => {
  it.each([
    ["foo-bar", 4],
    ["2026-12-23", 5],
    ["-1", 2],
    ["what?yes", 5],
    ["a—b", 1],
    ["src/view/list.ts", 16],
    ["~/.lervo/state", 14],
    ["a→b", 3],
  ])("keeps at most %s in parts of %i", (text, most) => {
    expect(widest(text)).toBe(most);
  });

  it("breaks between Korean characters, but not before what closes or after what opens", () => {
    expect(widest("가나다")).toBe(1);
    expect(widest("가나.")).toBe(2);
    expect(widest("가(나)다")).toBe(3);
    expect(widest("가a1나")).toBe(2);
  });
});

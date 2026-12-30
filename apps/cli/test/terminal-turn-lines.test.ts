import { describe, expect, it } from "vitest";

import { fitTurnLines, type TurnLine } from "../src/terminal-turn-lines.js";

const line = (kind: TurnLine["kind"], size: number): TurnLine => ({
  kind,
  text: `${kind} `.padEnd(size, "x"),
});
const bytes = (text: string) => Buffer.byteLength(text);

// pli_8abcee9f: a line past the budget went without a word.
describe("the lines of a turn within their budget", () => {
  it("adds every line whole when they fit, and says nothing more", () => {
    const lines = [line("pointer", 20), line("work", 30)];
    const { text, shown } = fitTurnLines("Context.", lines, 4096);
    expect(text).toBe(`Context.\n\n${lines[0]!.text}\n${lines[1]!.text}`);
    expect(shown).toEqual(lines);
    expect(fitTurnLines("Context.", [], 10)).toEqual({ text: "Context.", shown: [] });
  });

  it("names what a line left out was about, once a kind, and still adds a later one that fits", () => {
    const lines = [
      line("summary", 700),
      line("suspect", 900),
      line("suspect", 900),
      line("learned", 40),
      line("work", 900),
    ];
    const { text, shown } = fitTurnLines("Context.", lines, 1200);
    expect(shown).toEqual([lines[0], lines[3]]);
    expect(bytes(text)).toBeLessThanOrEqual(1200);
    const last = text.split("\n").at(-1)!;
    expect(last).toContain("`lervo knowledge freshness suspects`");
    expect(last).toContain("`lervo work list`");
    expect(last.split("suspects`")).toHaveLength(2);
    expect(last).not.toContain("summary set");
  });

  // Nothing shows these two again once the turn has ended, so the lines a command shows wait.
  it("gives room first to what only this prompt can hold, in its own place", () => {
    const pointers = [line("pointer", 60), line("pointer", 900)];
    const [governance, turnEnd] = [line("governance", 500), line("turnEnd", 200)];
    const lines = [...pointers, governance, turnEnd];
    const roomy = fitTurnLines("Context.", lines, 1000);
    expect(roomy.shown).toEqual([pointers[0], governance, turnEnd]);
    expect(roomy.text.indexOf(pointers[0]!.text)).toBeLessThan(roomy.text.indexOf(governance.text));
    expect(roomy.text).toContain("`lervo knowledge query`");
    const { text, shown } = fitTurnLines("Context. ".repeat(200), lines, 1000);
    expect(shown).toEqual([governance, turnEnd]);
    expect(text).toContain("Lervo context truncated");
    expect(bytes(text)).toBeLessThanOrEqual(1000);
  });

  // Every size, so no boundary drops a line without naming it or passes the budget.
  it("tells of every line that is not there, at every budget", () => {
    const lines = [line("unlinked", 120), line("turnEnd", 150), line("summary", 90)];
    const words = { unlinked: "without a link", turnEnd: "could not read", summary: "summary set" };
    const context = "가나다 ".repeat(200);
    for (let budget = 700; budget <= bytes(context) + 400; budget += 1) {
      const { text, shown } = fitTurnLines(context, lines, budget);
      expect(bytes(text)).toBeLessThanOrEqual(budget);
      for (const { kind, text: whole } of lines)
        expect(text.includes(whole) || text.includes(words[kind as keyof typeof words])).toBe(true);
      expect(shown.every((item) => text.includes(item.text))).toBe(true);
    }
  });
});

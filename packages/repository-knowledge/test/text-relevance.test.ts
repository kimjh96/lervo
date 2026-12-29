import { describe, expect, it } from "vitest";

import { textRelevance } from "../src/index.js";

const ranked = (sought: string, texts: Record<string, string>, limit = 10) => {
  const relevance = textRelevance(sought);
  for (const [key, text] of Object.entries(texts)) relevance.add(key, text);
  return relevance.first(limit);
};

describe("the texts closest to what a sentence says", () => {
  it("leave out every text that shares no word with it", () => {
    expect(ranked("retrieval mode", { a: "Paint a button", b: "Drop the retrieval path" })).toEqual(
      ["b"],
    );
    expect(ranked("retrieval", {})).toEqual([]);
  });

  it("put a word few texts hold before words most of them hold", () => {
    const common = Object.fromEntries(
      Array.from({ length: 9 }, (_, index) => [`common${index}`, "remove the mode"]),
    );
    const order = ranked("remove the retrieval mode", { ...common, rare: "retrieval cut" });
    expect(order[0]).toBe("rare");
  });

  it("put more of the sought words before one of them repeated", () => {
    expect(
      ranked("retrieval mode", { repeated: "mode mode mode mode", both: "retrieval mode x y" })[0],
    ).toBe("both");
  });

  it("put a short text before a long one that shares as much", () => {
    const long = `retrieval ${"filler ".repeat(200)}`;
    expect(ranked("retrieval", { long, short: "retrieval out" })).toEqual(["short", "long"]);
  });

  it("read words in any letters, whatever their case and width", () => {
    expect(
      ranked("검색 방식을 LEGACY", { a: "검색 제거", b: "ｌｅｇａｃｙ path", c: "그림" }),
    ).toHaveLength(2);
  });

  it("are the same when a ranking is taken up again as when all is read at once", () => {
    const texts = { a: "one two", b: "paint", c: "two two filler", d: "one", e: "three one two" };
    const entries = Object.entries(texts);
    const [whole, before] = [textRelevance("one two three"), textRelevance("one two three")];
    entries.forEach((entry) => whole.add(...entry));
    entries.slice(0, 3).forEach((entry) => before.add(...entry));
    const kept = JSON.parse(JSON.stringify(before.keep(10))) as ReturnType<typeof before.keep>;
    const after = textRelevance("one two three", kept);
    entries.slice(3).forEach((entry) => after.add(...entry));
    expect(after.keep(10)).toEqual(whole.keep(10));
    expect(before.keep(1).first).toHaveLength(1);
  });

  it("are at most as many as asked for, the closest of them", () => {
    const texts = { a: "one", b: "one two", c: "one two three" };
    expect(ranked("one two three", texts, 1)).toEqual(["c"]);
  });
});

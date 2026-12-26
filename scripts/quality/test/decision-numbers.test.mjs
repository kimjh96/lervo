import assert from "node:assert/strict";

import { describe, it } from "vitest";

import { decisionRecords, judgeNumber, nextNumber, recordSlug } from "../lib/decision-numbers.mjs";

const at = (number, slug) => ({ number, slug, path: `docs/decisions/x/${number}-${slug}.md` });
const judge = (known) =>
  judgeNumber({
    record: at("0010", "mine"),
    branch: [at("0010", "mine")],
    earlier: [],
    landed: [],
    published: [],
    claimed: null,
    ...known,
  });

describe("a decision record's number", () => {
  it("is read from records only", () => {
    assert.deepEqual(
      decisionRecords([
        "docs/decisions/a/b/0010-mine.md",
        "docs/decisions/index.md",
        "docs/other/0011-x.md",
      ]).map(({ number, slug }) => [number, slug]),
      [["0010", "mine"]],
    );
  });

  it("follows the highest one and never fills a gap or passes four digits", () => {
    assert.equal(nextNumber(["0003", "0010"]), "0011");
    assert.equal(nextNumber([]), "0001");
    assert.throws(() => nextNumber(["9999"]), /^Error: decision_numbers_spent: /u);
  });

  it("names a file the way the records do, and refuses a title that names none", () => {
    assert.equal(recordSlug("Keep Lervo's log, once (again)."), "keep-lervos-log-once-again");
    assert.throws(() => recordSlug("결정"), /^Error: decision_title_unusable: /u);
  });
});

describe("the judgement on a new record's number", () => {
  it("claims a number nobody holds", () => {
    assert.deepEqual(judge({}), { verdict: "claim" });
  });

  it("keeps one this record claimed, even when another branch pushed the number before", () => {
    const published = [at("0010", "theirs")];
    assert.equal(judge({ claimed: "mine", published }).verdict, "keep");
  });

  it("refuses one another record holds, and says where", () => {
    const theirs = [at("0010", "theirs")];
    const cases = {
      branch: { branch: [at("0010", "mine"), ...theirs], earlier: theirs, claimed: "theirs" },
      default_branch: { landed: theirs, claimed: "mine" },
      claim: { claimed: "theirs" },
      pushed_branch: { published: theirs },
    };
    for (const [where, known] of Object.entries(cases))
      assert.deepEqual(judge(known), { verdict: "refuse", holder: "theirs", where }, where);
  });

  it("keeps the number of a record that moved, or changed its title on this branch", () => {
    const earlier = [at("0010", "old-title")];
    assert.equal(judge({ earlier, claimed: "old-title" }).verdict, "keep");
    assert.equal(judge({ earlier, landed: earlier }).verdict, "keep");
    assert.equal(judge({ landed: [at("0010", "mine")] }).verdict, "keep");
  });
});

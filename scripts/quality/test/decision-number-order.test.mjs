// The order of effects when taking and checking a decision number, on a stand-in for Git.
import assert from "node:assert/strict";

import { describe, it } from "vitest";

import { refusedNumbers, takeNumber } from "../lib/decision-number-claims.mjs";

const at = (number, slug) => ({ number, slug, path: `docs/decisions/x/${number}-${slug}.md` });
const quiet = {
  claimed: async () => null,
  recordsAt: async () => [at("0001", "first")],
  recordsAddedIn: async () => [],
  claims: async () => [],
  claim: async (_number, slug) => slug,
  release: async () => undefined,
};
const take = (git) =>
  takeNumber({
    git: { ...quiet, ...git },
    remote: "origin",
    defaultBranch: "main",
    title: "Mine",
  });
const check = (git) =>
  refusedNumbers({
    git: {
      ...quiet,
      recordsAt: async (revision) =>
        revision === "head" ? [at("0001", "first"), at("0002", "mine")] : [at("0001", "first")],
      ...git,
    },
    remote: "origin",
    defaultBranch: "main",
    base: "base",
    head: "head",
  });

describe("the order of a decision number's effects", () => {
  it("moves to the next number when another claim lands between the reading and its own", async () => {
    const asked = [];
    const claim = async (number, slug) => {
      asked.push(number);
      return number === "0002" ? "theirs" : slug;
    };
    assert.deepEqual(await take({ claim }), { number: "0003", slug: "mine" });
    assert.deepEqual(asked, ["0002", "0003"]);
  });

  it("goes above the highest claim, even past a gap", async () => {
    const claims = async () => [{ number: "0005", own: false }];
    assert.equal((await take({ claims })).number, "0006");
  });

  it("refuses a push whose claim another record won after the reading", async () => {
    const [refused] = await check({ claim: async () => "theirs" });
    assert.deepEqual([refused.holder, refused.where], ["theirs", "claim"]);
  });

  it("claims nothing for a push that adds no record", async () => {
    const claim = async () => assert.fail("claimed");
    assert.deepEqual(await check({ recordsAt: quiet.recordsAt, claim }), []);
  });

  it("passes a failed claim on instead of giving or accepting the number", async () => {
    const claim = async () => Promise.reject(new Error("cannot lock ref"));
    await assert.rejects(take({ claim }), /cannot lock ref/u);
    await assert.rejects(check({ claim }), /cannot lock ref/u);
  });
});

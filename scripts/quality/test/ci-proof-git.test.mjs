import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { commitHere, gitIn, proofGit } from "../lib/ci-proof-git.mjs";
import { createProofRepository } from "./fixtures/ci-proof-repository.mjs";

const GONE = "f".repeat(40);

let origin;
let checkout;
let git;
beforeEach(async () => {
  [origin, checkout] = await Promise.all([createProofRepository(), createProofRepository()]);
  checkout.git("remote", "add", "origin", origin.root);
  git = gitIn(checkout.root);
});
afterEach(() => Promise.all([origin.remove(), checkout.remove()]));

describe("what Git says of the commits that runs tested (ADR-1183, step 3)", () => {
  it("fetches a commit by its name, and says when GitHub has it no more", async () => {
    const commit = await origin.commit({ "a.txt": "1" });
    const asked = proofGit({ git });
    expect(commitHere(git, commit)).toBe(false);
    expect(asked.fetched(commit)).toBe(true);
    expect(commitHere(git, commit)).toBe(true);
    expect(asked.fetched(GONE)).toBe(false);
  });

  it("never reads an origin that did not answer as a commit that is gone", async () => {
    checkout.git("remote", "set-url", "origin", `${origin.root}-nowhere`);
    const asked = proofGit({ git });
    const lost = { revision: GONE, tree: GONE, parents: ["d".repeat(40), "e".repeat(40)] };
    expect(() => asked.fetched(GONE)).toThrow(/nowhere/u);
    expect(() => asked.reaches(lost, GONE)).toThrow(/nowhere/u);
    const broken = gitIn(checkout.root);
    await checkout.remove();
    expect(() => commitHere(broken, GONE)).toThrow();
  });

  it("says no for a commit that is elsewhere, one that is not here, and a merge with conflicts", async () => {
    const start = await checkout.commit({ "a.txt": "0" });
    const one = await checkout.commit({ "a.txt": "1" });
    checkout.git("checkout", "--quiet", "--detach", start);
    const other = await checkout.commit({ "a.txt": "2" });
    const asked = proofGit({ git });
    expect(asked.isAncestor(start, one)).toBe(true);
    expect(asked.isAncestor(one, other)).toBe(false);
    expect(asked.isAncestor(GONE, one)).toBe(false);
    expect(asked.reaches({ revision: GONE, tree: GONE, parents: [one, other] }, one)).toBe(false);
  });
});

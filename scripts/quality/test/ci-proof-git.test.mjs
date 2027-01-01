import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { commitHere, gitIn, proofGit } from "../lib/ci-proof-git.mjs";
import { proofPlaces } from "../lib/ci-proof-places.mjs";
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

  it("finds what a landing of one head left, by the merge that gave main its tree (ADR-1214)", async () => {
    const on = (branch, from, files) => {
      origin.git("checkout", "--quiet", "-B", branch, from);
      return origin.commit(files);
    };
    const join = (branch, from, head, message) => {
      origin.git("checkout", "--quiet", "-B", branch, from);
      origin.git("merge", "--quiet", "--no-ff", "-m", message, head);
      return origin.git("rev-parse", "HEAD");
    };
    const start = await origin.commit({ "a.txt": "0" });
    const head = await on("noel/one", start, { "one.txt": "1" });
    const other = await on("eren/two", start, { "two.txt": "1" });
    const landing = join("landing/lone/1-a", start, head, "the landing");
    const dropped = join("landing/lone/2-b", start, other, "a landing that did not merge");
    const merge = join("main", start, head, "the pull request");
    const next = join("landing/lone/2-c", merge, other, "the next landing");
    origin.git("branch", "--quiet", "-D", "landing/lone/1-a");
    checkout.git("fetch", "--quiet", "origin", "main", next);
    expect(merge).not.toBe(landing);

    const asked = proofGit({ git });
    expect(asked.mergedAlone(landing, merge)).toBe(true);
    expect(asked.mergedAlone(landing, start)).toBe(false);
    expect(asked.mergedAlone(dropped, merge)).toBe(false);
    expect(asked.mergedAlone(GONE, merge)).toBe(false);

    const placeOf = (branch, commit) =>
      proofPlaces({
        git: asked,
        branch: "landing/lone/2-c",
        head: next,
        tested: { revision: next, parents: [merge, other] },
      }).find(({ holds }) => holds({ head_branch: branch, head_sha: commit }))?.place;
    expect(placeOf("landing/lone/1-a", landing)).toBe("main");
    expect(placeOf("landing/lone/2-b", dropped)).toBeUndefined();
    expect(placeOf("noel/one", head)).toBeUndefined();
  });

  it("takes no pass from a landing when main merged its head with another tree", async () => {
    const start = await origin.commit({ "a.txt": "0" });
    origin.git("checkout", "--quiet", "-b", "head");
    const head = await origin.commit({ "one.txt": "1" });
    origin.git("checkout", "--quiet", "-b", "landing", start);
    origin.git("merge", "--quiet", "--no-ff", "-m", "the landing", head);
    const landing = origin.git("rev-parse", "HEAD");
    origin.git("checkout", "--quiet", "main");
    origin.git("merge", "--quiet", "--no-ff", "--no-commit", head);
    const merge = await origin.commit({ "a.txt": "by hand" });
    checkout.git("fetch", "--quiet", "origin", "main");
    expect(proofGit({ git }).mergedAlone(landing, merge)).toBe(false);
  });
});

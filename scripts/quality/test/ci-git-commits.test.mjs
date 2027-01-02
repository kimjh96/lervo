import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { commitFetched, commitHere, gitIn } from "../lib/ci-git-commits.mjs";
import { createGitRepository } from "./fixtures/ci-git-repository.mjs";

const GONE = "f".repeat(40);

let origin;
let checkout;
let git;
beforeEach(async () => {
  [origin, checkout] = await Promise.all([createGitRepository(), createGitRepository()]);
  checkout.git("remote", "add", "origin", origin.root);
  git = gitIn(checkout.root);
});
afterEach(() => Promise.all([origin.remove(), checkout.remove()]));

describe("what Git says of the commits that runs tested", () => {
  it("fetches a commit by its name, and says when GitHub has it no more", async () => {
    const commit = await origin.commit({ "a.txt": "1" });
    expect(commitHere(git, commit)).toBe(false);
    expect(commitFetched(git, commit)).toBe(true);
    expect(commitHere(git, commit)).toBe(true);
    expect(commitFetched(git, GONE)).toBe(false);
  });

  it("never reads an origin that did not answer as a commit that is gone", async () => {
    checkout.git("remote", "set-url", "origin", `${origin.root}-nowhere`);
    expect(() => commitFetched(git, GONE)).toThrow(/nowhere/u);
    const broken = gitIn(checkout.root);
    await checkout.remove();
    expect(() => commitHere(broken, GONE)).toThrow();
  });
});

import { describe, expect, it } from "vitest";

import { changedReviewPaths } from "../lib/code-convention-reviews.mjs";

const registry = (reviews, reviewLineThreshold = 400) =>
  JSON.stringify({ schemaVersion: 1, reviewLineThreshold, reviews });
const review = (path, contentHash = "sha256:a") => ({ path, contentHash });
const base = [review("apps/a.ts"), review("apps/b.ts")];

describe("which paths a change to the structural reviews names", () => {
  it("names the source of a review that joined, left, or changed", () => {
    const next = [review("apps/b.ts", "sha256:b"), review("apps/c.ts")];
    expect(changedReviewPaths(registry(base), registry(next))).toEqual([
      "apps/a.ts",
      "apps/b.ts",
      "apps/c.ts",
    ]);
  });

  it("cannot name the paths of another threshold or of no registry", () => {
    expect(changedReviewPaths(registry(base), registry(base, 300))).toBeNull();
    expect(changedReviewPaths(registry(base), "{}")).toBeNull();
  });
});

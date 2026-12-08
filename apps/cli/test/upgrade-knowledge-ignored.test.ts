import { describe, expect, it } from "vitest";

import { repositoryWritesOf } from "../src/upgrade-knowledge-ignored.js";

// pli_4f7ad103: the host follower applies a knowledge plan only when it reads the whole plan and
// Git ignores every path it changes. A plan it cannot read is never taken as writing nothing.
describe("a knowledge plan the follower cannot read writes the repository", () => {
  const root = "/nonexistent/lervo-upgrade-knowledge-ignored";

  it.each([
    ["operations that are not a list", { operations: "update" }],
    ["an operation that is not an object", [null]],
    ["an operation without a path", [{ action: "update" }]],
    ["an operation without an action", [{ path: "AGENTS.md" }]],
    ["a destination that is not a path", [{ path: "a.md", action: "move", destinationPath: 7 }]],
  ])("holds %s", async (_case, operations) => {
    expect(await repositoryWritesOf(root, "safe_apply", operations)).toEqual({
      writesRepository: true,
    });
  });

  it("says nothing of a plan the follower could not apply anyway", async () => {
    expect(await repositoryWritesOf(root, "review_required", [null])).toEqual({});
  });
});

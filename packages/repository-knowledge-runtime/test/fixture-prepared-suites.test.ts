import { access, rm } from "node:fs/promises";
import { resolve } from "node:path";

import { expect, it, vi } from "vitest";

import { fixture } from "./fixture.js";

// This file sees no view, as a file that stands in for the store's contracts may. The first file of
// a run that needs a repository prepares it for all of them, so what it prepares must not follow
// what it alone sees. Another file's tests failed when such a file came first.
vi.mock("../src/knowledge-store-view-location.js", async (original) => ({
  ...(await original<typeof import("../src/knowledge-store-view-location.js")>()),
  knowledgeStoreViewOf: async () => null,
}));

it("prepares the suites of a view's delegation for its checkout too, whatever this file mocks", async () => {
  // Options no other file uses, so this file is the one that prepares the repository.
  const f = await fixture(true, false, true, 0, 4, ["docs/prepared-here/**"]);
  try {
    const checkout = resolve(f.directory, "checkout");
    expect(f.root).not.toBe(checkout);
    for (const root of [checkout, f.root])
      for (const suiteId of ["knowledge.fixture", "knowledge.alpha"])
        await access(resolve(root, ".lervo/verifications", `${suiteId}.yaml`));
  } finally {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

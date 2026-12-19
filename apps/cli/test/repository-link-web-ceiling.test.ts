import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { linkWebOf, readLinkWebInput } from "../src/link-web-projection.js";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

/**
 * ADR-0852 section 7: the repository's own link web may not gain an `Amends:` header whose
 * target does not link back, or a canonical document that nothing links to. Each ceiling is the
 * count on `main` when the check landed; a change that repairs entries lowers its ceiling to the
 * new count, and no change raises it.
 */
const LINK_WEB_CEILING = { missingBacklinks: 99, orphans: 140 } as const;

describe("the repository's link web", () => {
  it("adds no amendment without its back link and no canonical document linked from nowhere", async () => {
    const web = linkWebOf(await readLinkWebInput(repositoryRoot));
    const missing = web.missingBacklinks.map((entry) => `${entry.path} -> ${entry.target}`);
    expect(
      missing.length,
      `Add the back link to each target, or lower the ceiling after a repair:\n${missing.join("\n")}`,
    ).toBeLessThanOrEqual(LINK_WEB_CEILING.missingBacklinks);
    expect(
      web.orphans.length,
      `Link each canonical document from the document that should lead to it:\n${web.orphans.join("\n")}`,
    ).toBeLessThanOrEqual(LINK_WEB_CEILING.orphans);
  }, 60_000);
});

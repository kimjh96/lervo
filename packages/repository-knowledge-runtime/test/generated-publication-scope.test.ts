import { expect, it } from "vitest";

import { writesOnlyGeneratedPublication } from "../src/lifecycle-plan-scope.js";

const operation = (
  path: string,
  ownership: "lervo_generated" | "user" = "lervo_generated",
  action: "create" | "update" | "delete" | "unchanged" = "create",
) => ({ path, ownership, action });

// ADR-0927: whose file each operation writes allows a plan; the folder alone allows nothing.
it.each([
  ["a page under the root", "docs", [operation("docs/index.md")], true],
  ["a managed path beside it", "docs", [operation(".lervo/state/knowledge/current/x.json")], true],
  ["any generated file when the root is the repository", ".", [operation("index.md")], true],
  ["a person's document under the root", "docs", [operation("docs/guide.md", "user")], false],
  ["a person's document deleted there", "docs", [operation("docs/a.md", "user", "delete")], false],
  ["a generated file outside the root", "docs", [operation("README.md")], false],
  ["a folder that only starts alike", "docs", [operation("docs-old/index.md")], false],
  ["one such file among pages", "docs", [operation("docs/index.md"), operation("x.md")], false],
  ["a file it leaves as it is", "docs", [operation("README.md", "user", "unchanged")], true],
])("%s", (_name, root, operations, allowed) => {
  expect(writesOnlyGeneratedPublication({ operations }, root)).toBe(allowed);
});

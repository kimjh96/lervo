import { sha256 } from "@lervo/repository-knowledge";
import { expect, it } from "vitest";

import { lifecycleChangedPaths, lifecyclePlannedWrites } from "../src/lifecycle-plan-scope.js";

const old = sha256("old");
const written = sha256("new");
const at = (path: string, action: string, rest: object = {}) => ({ path, action, ...rest });

it("names what a plan leaves at every path it changes", () => {
  const plan = {
    operations: [
      at("created.md", "create", { desiredHash: written }),
      at("updated.md", "update", { expectedCurrentHash: old, desiredHash: written }),
      at("deleted.md", "delete", { expectedCurrentHash: old }),
      at("from.md", "move", { destinationPath: "to.md", expectedCurrentHash: old }),
      at("a.md", "move_update", {
        destinationPath: "b.md",
        expectedCurrentHash: old,
        desiredHash: written,
      }),
      at("same.md", "unchanged", { desiredHash: old }),
    ],
  };
  const writes = lifecyclePlannedWrites(plan);
  expect(Object.fromEntries(writes)).toEqual({
    "created.md": written,
    "updated.md": written,
    "deleted.md": null,
    "from.md": null,
    "to.md": old,
    "a.md": null,
    "b.md": written,
  });
  expect([...writes.keys()].sort()).toEqual([...lifecycleChangedPaths(plan)].sort());
});

it("refuses a plan that does not say what it writes", () => {
  expect(() => lifecyclePlannedWrites({ operations: [at("page.md", "update")] })).toThrow(
    "The plan does not say what it writes to page.md.",
  );
});

import { join } from "node:path";

import { describe, expect, it } from "vitest";

// @ts-expect-error The comparison is a plain Node script without type declarations.
import { differences, requireOwnIds, revisionAliases } from "../scripts/compare-catalog.mjs";

const shots = (entries: Record<string, string>) =>
  new Map(Object.entries(entries).map(([key, bytes]) => [key, Buffer.from(bytes)]));

describe("the catalog comparison", () => {
  it("fails a changed or a gone section and lists a new one", () => {
    const base = shots({ "light/Button": "a", "dark/Button": "b", "light/Sheet": "c" });
    const head = shots({ "light/Button": "a", "dark/Button": "B", "light/Kbd": "d" });
    expect(differences(base, head)).toEqual({
      changed: ["dark/Button"],
      gone: ["light/Sheet"],
      added: ["light/Kbd"],
    });
  });

  it("finds nothing between equal shots", () => {
    const base = shots({ "light/Button": "a", "dark/Button": "b" });
    expect(differences(base, shots({ "light/Button": "a", "dark/Button": "b" }))).toEqual({
      changed: [],
      gone: [],
      added: [],
    });
  });

  it("knows a section by its own id and refuses one without it or with another's", () => {
    expect(() => requireOwnIds(["Button", "Sheet"])).not.toThrow();
    expect(() => requireOwnIds(["Button", null])).toThrow("section 2 has no id");
    expect(() => requireOwnIds(["Button", "Sheet", "Button"])).toThrow("the id Button");
  });

  it("points a revision at its own design system packages, export by export", () => {
    // The working tree stands in for a revision's sources: the same folders, the same manifests.
    const tree = join(import.meta.dirname, "../../..");
    const aliases = revisionAliases(tree) as { find: RegExp; replacement: string }[];
    const target = (path: string) => aliases.find(({ find }) => find.test(path))?.replacement;
    expect(target("@lervo/ui")).toBe(join(tree, "packages/ui/src/index.ts"));
    expect(target("@lervo/ui/base.css")).toBe(join(tree, "packages/ui/src/base.css"));
    expect(target("@lervo/design-tokens/tokens.json")).toBe(
      join(tree, "packages/design-tokens/tokens.json"),
    );
    // An export alias matches its path whole, so the root alias never takes a subpath.
    expect(target("@lervo/ui/src/Button")).toBeUndefined();
  });
});

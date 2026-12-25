import { describe, expect, it } from "vitest";

import { changedFrozenPaths } from "../lib/frozen-format-list.mjs";

const hash = (digit) => `# sha256:${digit.repeat(64)}`;
const list = (entries, { ignored = "node_modules/", schema = 2 } = {}) =>
  [
    ignored,
    `# lervo:begin knowledge-format-frozen schema=${schema}`,
    ...entries,
    "# lervo:end knowledge-format-frozen",
    "",
  ].join("\n");
const base = [hash("a"), "/docs/a.md", hash("b"), "/docs/b.md"];

describe("which paths a frozen-list change names", () => {
  it("names an entry that left, joined, or records another hash", () => {
    expect(changedFrozenPaths(list(base), list(base.slice(2)))).toEqual(["docs/a.md"]);
    expect(changedFrozenPaths(list(base.slice(2)), list(base))).toEqual(["docs/a.md"]);
    expect(changedFrozenPaths(list(base), list([...base.slice(0, 2), hash("c"), base[3]]))).toEqual(
      ["docs/b.md"],
    );
    expect(changedFrozenPaths(list(base), list(base.filter((line) => line !== hash("a"))))).toEqual(
      ["docs/a.md"],
    );
  });

  it("names nothing when only the order changed", () => {
    expect(changedFrozenPaths(list(base), list([...base.slice(2), ...base.slice(0, 2)]))).toEqual(
      [],
    );
  });

  it("cannot name the paths of a change outside the block or of the block itself", () => {
    expect(changedFrozenPaths(list(base), list(base, { ignored: "dist/" }))).toBeNull();
    expect(changedFrozenPaths("node_modules/\n", list(base))).toBeNull();
    expect(changedFrozenPaths(list(base), "node_modules/\n")).toBeNull();
  });

  it("names an entry whose pattern characters are escaped", () => {
    const entry = "/apps/\\[lang\\]/page.md";
    expect(changedFrozenPaths(list(base), list([...base, entry]))).toEqual(["apps/[lang]/page.md"]);
  });

  it("cannot name the paths of a changed entry that is a pattern", () => {
    for (const pattern of ["/docs/*.md", "/docs/", "!/docs/a.md", "a.md", "/docs/[ab].md"])
      expect(changedFrozenPaths(list(base), list([...base, pattern])), pattern).toBeNull();
    // A pattern both texts hold did not change, so it reaches nothing new.
    expect(
      changedFrozenPaths(list([...base, "/x/*.md"]), list([...base.slice(2), "/x/*.md"])),
    ).toEqual(["docs/a.md"]);
  });
});

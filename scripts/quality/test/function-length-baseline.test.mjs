import { describe, expect, it } from "vitest";

import { changedFunctionLengthPaths } from "../lib/function-length-baseline.mjs";

const baseline = (functions, rest = { schemaVersion: 1, limit: 150 }) =>
  JSON.stringify({ ...rest, functions });
const base = { "apps/a.ts:run": 200, "apps/b.ts:Owner.read": 180, "apps/b.ts:Owner.read#2": 170 };

describe("which paths a function length baseline change names", () => {
  it("names the source of an entry that changed, left, or joined, once each", () => {
    const { "apps/a.ts:run": _removed, ...withoutA } = base;
    expect(changedFunctionLengthPaths(baseline(base), baseline(withoutA))).toEqual(["apps/a.ts"]);
    expect(changedFunctionLengthPaths(baseline(withoutA), baseline(base))).toEqual(["apps/a.ts"]);
    expect(
      changedFunctionLengthPaths(
        baseline(base),
        baseline({ ...base, "apps/b.ts:Owner.read": 160, "apps/b.ts:Owner.read#2": 155 }),
      ),
    ).toEqual(["apps/b.ts"]);
    expect(changedFunctionLengthPaths(baseline(base), baseline(base))).toEqual([]);
  });

  it("cannot name the paths of another field's change, a key without a path, or no baseline", () => {
    const other = baseline(base, { schemaVersion: 1, limit: 100 });
    expect(changedFunctionLengthPaths(baseline(base), other)).toBeNull();
    expect(changedFunctionLengthPaths(baseline(base), baseline({ ...base, run: 1 }))).toBeNull();
    for (const text of ["", "{}", "[]", "null", '{"functions":[]}'])
      expect(changedFunctionLengthPaths(baseline(base), text), text).toBeNull();
  });
});
